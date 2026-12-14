import { NextResponse } from "next/server";
import { z } from "zod";
import {
  buildSignedCheckoutWebhook,
  processStripeWebhook,
} from "@/lib/billing";
import { handleApiError, resolveActorContext } from "@/lib/context";
import { assertOwnerRole, getWorkspaceStore } from "@/lib/store";

const demoUpgradeSchema = z
  .object({
    replayEventId: z.string().trim().optional(),
  })
  .optional();

/**
 * Owner-only Demo Checkout helper.
 * Constructs a genuinely HMAC-SHA256 signed `checkout.session.completed` payload
 * and dispatches it through the exact same signature-verified webhook processor.
 */
export async function POST(request: Request) {
  try {
    const actor = resolveActorContext(request);
    assertOwnerRole(actor.role, "upgrade tenant plan");

    let replayEventId: string | undefined;
    try {
      const json: unknown = await request.json();
      const parsed = demoUpgradeSchema.safeParse(json);
      if (parsed.success && parsed.data?.replayEventId) {
        replayEventId = parsed.data.replayEventId;
      }
    } catch {
      // Empty request body is valid for a fresh upgrade.
    }

    const store = getWorkspaceStore();
    await store.getTenant(actor);

    const signed = buildSignedCheckoutWebhook({
      tenantId: actor.tenantId,
      eventId: replayEventId,
    });

    const result = await processStripeWebhook({
      rawBody: signed.rawBody,
      signatureHeader: signed.signatureHeader,
      store,
    });

    return NextResponse.json({
      ...result,
      signedHeaderPreview: `${signed.signatureHeader.slice(0, 28)}...`,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
