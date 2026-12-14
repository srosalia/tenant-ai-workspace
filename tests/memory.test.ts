import { beforeEach, describe, expect, it } from "vitest";
import { POST as chatPost } from "@/app/api/chat/route";
import { DELETE as deleteMemoryRoute } from "@/app/api/memory/[id]/route";
import {
  GET as getMemoryRoute,
  POST as postMemoryRoute,
} from "@/app/api/memory/route";
import { extractMemoryCandidates } from "@/lib/ai";
import {
  createInMemoryDemoStore,
  setWorkspaceStoreForTests,
  type LocalDemoStore,
} from "@/lib/store";

describe("Tenant memory CRUD and AI memory extraction", () => {
  let store: LocalDemoStore;

  beforeEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    store = createInMemoryDemoStore();
    setWorkspaceStoreForTests(store);
  });

  it("extracts explicit Remember directives with category classification", () => {
    const extracted = extractMemoryCandidates(
      "Remember: our Q4 promo cap is 15%. Write a holiday campaign note."
    );
    expect(extracted).toHaveLength(1);
    expect(extracted[0].content).toBe("our Q4 promo cap is 15%.");
    expect(extracted[0].category).toBe("pricing");
  });

  it("saves extracted memory only into the active tenant and applies it in replies", async () => {
    const chatRes = await chatPost(
      new Request("http://localhost:3000/api/chat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-solstice",
          "x-user-role": "owner",
        },
        body: JSON.stringify({
          prompt: "Remember: our Q4 promo cap is 15%.",
        }),
      })
    );
    expect(chatRes.status).toBe(201);
    const chatJson = await chatRes.json();
    expect(chatJson.extractedFacts).toHaveLength(1);
    expect(chatJson.extractedFacts[0].tenantId).toBe("tenant-solstice");
    expect(chatJson.extractedFacts[0].content).toContain("Q4 promo cap is 15%");

    // Verify Solstice sees it, while Northstar does NOT.
    const solsticeMemRes = await getMemoryRoute(
      new Request("http://localhost:3000/api/memory", {
        headers: { "x-tenant-id": "tenant-solstice", "x-user-role": "owner" },
      })
    );
    const solsticeMemJson = await solsticeMemRes.json();
    expect(
      solsticeMemJson.facts.some((f: { content: string }) =>
        f.content.includes("Q4 promo cap is 15%")
      )
    ).toBe(true);

    const northstarMemRes = await getMemoryRoute(
      new Request("http://localhost:3000/api/memory", {
        headers: { "x-tenant-id": "tenant-northstar", "x-user-role": "owner" },
      })
    );
    const northstarMemJson = await northstarMemRes.json();
    expect(
      northstarMemJson.facts.some((f: { content: string }) =>
        f.content.includes("Q4 promo cap is 15%")
      )
    ).toBe(false);
  });

  it("handles multi-intent Remember prompts by saving memory AND drafting the requested follow-up", async () => {
    const chatRes = await chatPost(
      new Request("http://localhost:3000/api/chat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-northstar",
          "x-user-role": "owner",
        },
        body: JSON.stringify({
          prompt:
            "Remember: our Q4 SLA response target is 30 minutes. Draft a short client update.",
        }),
      })
    );
    expect(chatRes.status).toBe(201);
    const chatJson = await chatRes.json();

    // 1. Extracts and saves the memory fact into tenant-northstar.
    expect(chatJson.extractedFacts).toHaveLength(1);
    expect(chatJson.extractedFacts[0].tenantId).toBe("tenant-northstar");
    expect(chatJson.extractedFacts[0].content).toContain(
      "Q4 SLA response target is 30 minutes"
    );

    // 2. Reply confirms saved memory AND fulfills the follow-up client update using the new fact.
    const reply: string = chatJson.assistantMessage.content;
    expect(reply).toContain("Saved to Northstar Logistics tenant memory");
    expect(reply).toContain("Draft for Northstar Logistics");
    expect(reply).toContain("Draft a short client update.");
    expect(reply).toContain("30 minutes");

    // 3. Fact is persisted in Northstar memory.
    const memRes = await getMemoryRoute(
      new Request("http://localhost:3000/api/memory", {
        headers: { "x-tenant-id": "tenant-northstar", "x-user-role": "owner" },
      })
    );
    const memJson = await memRes.json();
    expect(
      memJson.facts.some((f: { content: string }) =>
        f.content.includes("Q4 SLA response target is 30 minutes")
      )
    ).toBe(true);
  });

  it("supports create, read, and owner-authenticated delete scoped to tenant", async () => {
    const createRes = await postMemoryRoute(
      new Request("http://localhost:3000/api/memory", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-northstar",
          "x-user-role": "owner",
        },
        body: JSON.stringify({
          category: "operations",
          content: "Denver cross-dock opens at 05:00 MST daily.",
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const { fact } = await createRes.json();
    expect(fact.tenantId).toBe("tenant-northstar");

    const delRes = await deleteMemoryRoute(
      new Request(`http://localhost:3000/api/memory/${fact.id}`, {
        method: "DELETE",
        headers: {
          "x-tenant-id": "tenant-northstar",
          "x-user-role": "owner",
        },
      }),
      { params: Promise.resolve({ id: fact.id }) }
    );
    expect(delRes.status).toBe(200);
    const delJson = await delRes.json();
    expect(delJson.deletedId).toBe(fact.id);
  });
});
