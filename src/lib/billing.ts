import { demoMode, unavailable } from "./supabase";
import crypto from "node:crypto";
import Stripe from "stripe";
import {
  InvalidSignatureError,
  ValidationError,
} from "./errors";
import {
  PRO_PLAN_CREDIT_LIMIT,
  PRO_PLAN_PRICE_CENTS,
} from "./seed";
import { assertOwnerRole, type WorkspaceStore } from "./store";
import type { ActorContext, BillingEvent, BillingMode, Tenant } from "./types";

const DEFAULT_DEMO_WEBHOOK_SECRET = "whsec_demo_tenant_ai_workspace_local";
const WEBHOOK_TOLERANCE_SECONDS = 300;

export function getActiveBillingMode(): BillingMode {
  if (demoMode()) return "demo_stripe";
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  return process.env.STRIPE_SECRET_KEY?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
    && process.env.NEXT_PUBLIC_APP_URL?.trim() && secret && secret !== DEFAULT_DEMO_WEBHOOK_SECRET
    ? "stripe" : "disabled";
}

export function getWebhookSecret(): string {
  if (getActiveBillingMode() === "disabled") unavailable();
  return process.env.STRIPE_WEBHOOK_SECRET?.trim() || DEFAULT_DEMO_WEBHOOK_SECRET;
}

/**
 * Produces a Stripe-compatible HMAC-SHA256 signature header: `t=<unix>,v1=<hex>`.
 */
export function signStripePayload(
  rawBody: string,
  secret: string = getWebhookSecret(),
  timestampSeconds: number = Math.floor(Date.now() / 1000)
): string {
  const signedPayload = `${timestampSeconds}.${rawBody}`;
  const digest = crypto
    .createHmac("sha256", secret)
    .update(signedPayload, "utf8")
    .digest("hex");
  return `t=${timestampSeconds},v1=${digest}`;
}

/**
 * Verifies a Stripe `Stripe-Signature` header using timing-safe HMAC-SHA256 comparison
 * and replay timestamp validation.
 */
export function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string = getWebhookSecret(),
  nowSeconds: number = Math.floor(Date.now() / 1000)
): { verified: true; timestamp: number } {
  if (!signatureHeader || !signatureHeader.trim()) {
    throw new InvalidSignatureError("Missing Stripe-Signature header.");
  }

  const parts = signatureHeader.split(",").map((part) => part.trim());
  let timestampStr: string | null = null;
  const signatures: string[] = [];

  for (const part of parts) {
    const [key, value] = part.split("=");
    if (key === "t" && value) {
      timestampStr = value;
    } else if (key === "v1" && value) {
      signatures.push(value);
    }
  }

  if (!timestampStr || signatures.length === 0) {
    throw new InvalidSignatureError(
      "Malformed Stripe-Signature header. Expected t=<ts>,v1=<hex>."
    );
  }

  const timestamp = Number.parseInt(timestampStr, 10);
  if (!Number.isFinite(timestamp)) {
    throw new InvalidSignatureError("Invalid webhook timestamp.");
  }

  if (Math.abs(nowSeconds - timestamp) > WEBHOOK_TOLERANCE_SECONDS) {
    throw new InvalidSignatureError(
      "Webhook timestamp outside 5-minute replay tolerance."
    );
  }

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "utf8");

  const matched = signatures.some((sig) => {
    const actualBuf = Buffer.from(sig, "utf8");
    if (actualBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  });

  if (!matched) {
    throw new InvalidSignatureError("HMAC-SHA256 digest mismatch.");
  }

  return { verified: true, timestamp };
}

export interface CheckoutSessionResult {
  mode: BillingMode;
  checkoutUrl: string | null;
  sessionId: string;
  eventId: string;
  amountCents: number;
  creditsGranted: number;
}

export async function initiateProUpgradeCheckout(params: {
  actor: ActorContext;
  store: WorkspaceStore;
  origin: string;
}): Promise<CheckoutSessionResult> {
  assertOwnerRole(params.actor.role, "upgrade tenant plan");
  const tenant = await params.store.getTenant(params.actor);
  const mode = getActiveBillingMode();

  if (mode === "disabled") unavailable();
  if (mode === "stripe") {
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!.trim());
    const priceId = process.env.STRIPE_PRO_PRICE_ID?.trim();
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer: tenant.stripeCustomerId ?? undefined,
      line_items: priceId
        ? [{ price: priceId, quantity: 1 }]
        : [
            {
              price_data: {
                currency: "usd",
                unit_amount: PRO_PLAN_PRICE_CENTS,
                recurring: { interval: "month" },
                product_data: {
                  name: "Tenant AI Workspace Pro (5,000 credits/mo)",
                },
              },
              quantity: 1,
            },
          ],
      metadata: {
        tenantId: tenant.id,
        plan: "pro",
        creditsGranted: String(PRO_PLAN_CREDIT_LIMIT),
      },
      success_url: `${params.origin}/?billing=success`,
      cancel_url: `${params.origin}/?billing=cancelled`,
    });

    return {
      mode: "stripe",
      checkoutUrl: session.url,
      sessionId: session.id,
      eventId: `evt_live_${session.id}`,
      amountCents: PRO_PLAN_PRICE_CENTS,
      creditsGranted: PRO_PLAN_CREDIT_LIMIT,
    };
  }

  const sessionId = `cs_demo_${crypto.randomBytes(6).toString("hex")}`;
  const eventId = `evt_demo_${crypto.randomBytes(6).toString("hex")}`;

  return {
    mode: "demo_stripe",
    checkoutUrl: null,
    sessionId,
    eventId,
    amountCents: PRO_PLAN_PRICE_CENTS,
    creditsGranted: PRO_PLAN_CREDIT_LIMIT,
  };
}

export interface StripeCheckoutWebhookPayload {
  id: string;
  type: string;
  data: {
    object: {
      id: string;
      amount_total?: number;
      payment_status?: string;
      mode?: string;
      currency?: string;
      subscription?: string | null;
      metadata?: {
        tenantId?: string;
        plan?: string;
        creditsGranted?: string | number;
      };
    };
  };
}

export function buildSignedCheckoutWebhook(params: {
  tenantId: string;
  eventId?: string;
  sessionId?: string;
  secret?: string;
}): {
  rawBody: string;
  signatureHeader: string;
  eventId: string;
} {
  const eventId =
    params.eventId || `evt_demo_${crypto.randomBytes(6).toString("hex")}`;
  const sessionId =
    params.sessionId || `cs_demo_${crypto.randomBytes(6).toString("hex")}`;

  const payload: StripeCheckoutWebhookPayload = {
    id: eventId,
    type: "checkout.session.completed",
    data: {
      object: {
        id: sessionId,
        amount_total: PRO_PLAN_PRICE_CENTS,
        subscription: `sub_pro_${params.tenantId}`,
        metadata: {
          tenantId: params.tenantId,
          plan: "pro",
          creditsGranted: PRO_PLAN_CREDIT_LIMIT,
        },
      },
    },
  };

  const rawBody = JSON.stringify(payload);
  const signatureHeader = signStripePayload(
    rawBody,
    params.secret ?? getWebhookSecret()
  );

  return { rawBody, signatureHeader, eventId };
}

export async function processStripeWebhook(params: {
  rawBody: string;
  signatureHeader: string | null;
  store: WorkspaceStore;
  secret?: string;
}): Promise<{
  status: "upgraded" | "duplicate_ignored" | "ignored_event_type";
  idempotent: boolean;
  signatureVerified: true;
  event?: BillingEvent;
  tenant?: Tenant;
}> {
  verifyStripeSignature(
    params.rawBody,
    params.signatureHeader,
    params.secret ?? getWebhookSecret()
  );

  let parsed: StripeCheckoutWebhookPayload;
  try {
    parsed = JSON.parse(params.rawBody) as StripeCheckoutWebhookPayload;
  } catch {
    throw new ValidationError("Webhook payload is not valid JSON.");
  }

  if (!parsed.id || !parsed.type) {
    throw new ValidationError("Webhook payload is missing id or type.");
  }

  if (parsed.type !== "checkout.session.completed") {
    return {
      status: "ignored_event_type",
      idempotent: true,
      signatureVerified: true,
    };
  }

  const session = parsed.data?.object;
  const tenantId = session?.metadata?.tenantId;
  if (!tenantId) {
    throw new ValidationError(
      "Webhook checkout.session.completed metadata is missing tenantId."
    );
  }

  const creditsGranted = Number(
    session.metadata?.creditsGranted ?? PRO_PLAN_CREDIT_LIMIT
  );
  const amountCents = Number(session.amount_total ?? PRO_PLAN_PRICE_CENTS);

  if (params.store.mode === "supabase" && (
    session.payment_status !== "paid" || session.mode !== "subscription" ||
    session.currency !== "usd" || session.amount_total !== PRO_PLAN_PRICE_CENTS ||
    session.metadata?.plan !== "pro" || creditsGranted !== PRO_PLAN_CREDIT_LIMIT ||
    !session.subscription
  )) throw new ValidationError("Unexpected checkout terms.");

  const result = await params.store.recordBillingUpgrade({
    eventId: parsed.id,
    tenantId,
    eventType: parsed.type,
    provider: getActiveBillingMode(),
    amountCents,
    creditsGranted: Number.isFinite(creditsGranted)
      ? creditsGranted
      : PRO_PLAN_CREDIT_LIMIT,
    signatureVerified: true,
    payload: {
      sessionId: session.id,
      plan: session.metadata?.plan ?? "pro",
      subscription: session.subscription ?? null,
    },
    subscriptionId: session.subscription ?? null,
  });

  return {
    status: result.status,
    idempotent: result.status === "duplicate_ignored",
    signatureVerified: true,
    event: result.event,
    tenant: result.tenant,
  };
}
