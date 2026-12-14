import { beforeEach, describe, expect, it } from "vitest";
import { POST as webhookPost } from "@/app/api/billing/webhook/route";
import {
  buildSignedCheckoutWebhook,
  signStripePayload,
  verifyStripeSignature,
} from "@/lib/billing";
import { InvalidSignatureError } from "@/lib/errors";
import {
  createInMemoryDemoStore,
  setWorkspaceStoreForTests,
  type LocalDemoStore,
} from "@/lib/store";

describe("Stripe HMAC webhook verification and idempotency", () => {
  let store: LocalDemoStore;

  beforeEach(() => {
    store = createInMemoryDemoStore();
    setWorkspaceStoreForTests(store);
  });

  it("rejects missing, tampered, or expired webhook signatures with HTTP 401", async () => {
    const signed = buildSignedCheckoutWebhook({
      tenantId: "tenant-solstice",
      eventId: "evt_test_invalid_sig",
    });

    // Missing header
    const missingRes = await webhookPost(
      new Request("http://localhost:3000/api/billing/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: signed.rawBody,
      })
    );
    expect(missingRes.status).toBe(401);

    // Tampered signature
    const badRes = await webhookPost(
      new Request("http://localhost:3000/api/billing/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": "t=1700000000,v1=deadbeef000000000000000000000000",
        },
        body: signed.rawBody,
      })
    );
    expect(badRes.status).toBe(401);

    // Expired timestamp (> 5 min old)
    const oldTimestamp = Math.floor(Date.now() / 1000) - 600;
    const expiredSig = signStripePayload(
      signed.rawBody,
      "whsec_demo_tenant_ai_workspace_local",
      oldTimestamp
    );
    expect(() =>
      verifyStripeSignature(
        signed.rawBody,
        expiredSig,
        "whsec_demo_tenant_ai_workspace_local"
      )
    ).toThrow(InvalidSignatureError);
  });

  it("verifies valid signature, upgrades tenant once, and ignores duplicate event_id", async () => {
    const signed = buildSignedCheckoutWebhook({
      tenantId: "tenant-solstice",
      eventId: "evt_idempotent_solstice_001",
    });

    // First delivery upgrades Free -> Pro
    const firstRes = await webhookPost(
      new Request("http://localhost:3000/api/billing/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": signed.signatureHeader,
        },
        body: signed.rawBody,
      })
    );
    expect(firstRes.status).toBe(200);
    const firstJson = await firstRes.json();
    expect(firstJson.status).toBe("upgraded");
    expect(firstJson.signatureVerified).toBe(true);
    expect(firstJson.tenant.plan).toBe("pro");
    expect(firstJson.tenant.creditLimit).toBe(5000);

    // Duplicate delivery with the same event_id must be safely ignored.
    const dupRes = await webhookPost(
      new Request("http://localhost:3000/api/billing/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": signed.signatureHeader,
        },
        body: signed.rawBody,
      })
    );
    expect(dupRes.status).toBe(200);
    const dupJson = await dupRes.json();
    expect(dupJson.status).toBe("duplicate_ignored");
    expect(dupJson.idempotent).toBe(true);

    const events = await store.listBillingEvents({
      tenantId: "tenant-solstice",
      userId: "user-solstice-owner",
      role: "owner",
    });
    expect(events.filter((e) => e.eventId === signed.eventId)).toHaveLength(1);
  });
});
