import { beforeEach, describe, expect, it } from "vitest";
import { POST as demoUpgradePost } from "@/app/api/billing/demo-upgrade/route";
import { POST as chatPost } from "@/app/api/chat/route";
import {
  createInMemoryDemoStore,
  setWorkspaceStoreForTests,
  type LocalDemoStore,
} from "@/lib/store";

function makeSolsticeChatRequest(prompt: string): Request {
  return new Request("http://localhost:3000/api/chat", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-tenant-id": "tenant-solstice",
      "x-user-role": "owner",
    },
    body: JSON.stringify({ prompt }),
  });
}

describe("Metered credit quota enforcement", () => {
  let store: LocalDemoStore;

  beforeEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    store = createInMemoryDemoStore();
    setWorkspaceStoreForTests(store);
  });

  it("returns HTTP 402 when Free tenant exhausts 50-credit quota and unlocks after Pro upgrade", async () => {
    // Seeded Solstice starts at 30/50 credits; each message costs 10 credits.
    const first = await chatPost(makeSolsticeChatRequest("Draft winter hero banner."));
    expect(first.status).toBe(201);
    const firstJson = await first.json();
    expect(firstJson.tenant.creditsUsed).toBe(40);

    const second = await chatPost(makeSolsticeChatRequest("Write checkout upsell note."));
    expect(second.status).toBe(201);
    const secondJson = await second.json();
    expect(secondJson.tenant.creditsUsed).toBe(50);

    // 3rd call exceeds 50/50 limit -> must return 402 without deducting credits.
    const blocked = await chatPost(makeSolsticeChatRequest("Write third promo email."));
    expect(blocked.status).toBe(402);
    const blockedJson = await blocked.json();
    expect(blockedJson.error.code).toBe("CREDIT_QUOTA_EXCEEDED");

    const tenantAfterBlock = await store.getTenantByIdInternal("tenant-solstice");
    expect(tenantAfterBlock?.creditsUsed).toBe(50);

    // Upgrade Solstice from Free (50) -> Pro (5,000) via signed Demo Checkout webhook.
    const upgradeRes = await demoUpgradePost(
      new Request("http://localhost:3000/api/billing/demo-upgrade", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-solstice",
          "x-user-role": "owner",
        },
        body: JSON.stringify({}),
      })
    );
    expect(upgradeRes.status).toBe(200);
    const upgradeJson = await upgradeRes.json();
    expect(upgradeJson.tenant.plan).toBe("pro");
    expect(upgradeJson.tenant.creditLimit).toBe(5000);

    // Subsequent chat succeeds immediately on the Pro quota.
    const unlocked = await chatPost(makeSolsticeChatRequest("Write post-upgrade launch copy."));
    expect(unlocked.status).toBe(201);
    const unlockedJson = await unlocked.json();
    expect(unlockedJson.tenant.creditsUsed).toBe(60);
    expect(unlockedJson.tenant.creditLimit).toBe(5000);
  });
});
