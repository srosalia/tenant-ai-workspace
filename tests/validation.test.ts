import { afterEach, beforeEach, expect, it } from "vitest";
import { POST as audit } from "@/app/api/audit/isolation/route";
import { POST as upgrade } from "@/app/api/billing/demo-upgrade/route";
import { POST as chat } from "@/app/api/chat/route";
import { POST as memory } from "@/app/api/memory/route";
import { createInMemoryDemoStore, setWorkspaceStoreForTests } from "@/lib/store";

function request(body: unknown) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json", "x-tenant-id": "tenant-solstice" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => setWorkspaceStoreForTests(createInMemoryDemoStore()));
afterEach(() => setWorkspaceStoreForTests(null));

it("checks prompt bounds after trimming and returns the validation contract", async () => {
  for (const prompt of [" x ", "x".repeat(2001)]) {
    const response = await chat(request({ prompt }));
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("VALIDATION_ERROR");
  }
  const accepted = await chat(request({ prompt: " hello " }));
  expect(accepted.status).toBe(201);
  expect((await accepted.json()).userMessage.content).toBe("hello");
});

it("preserves memory categories, content bounds and custom issue messages", async () => {
  const short = await memory(request({ category: "general", content: " ab " }));
  expect(short.status).toBe(400);
  expect((await short.json()).error.message).toBe("Memory fact must be at least 3 characters.");
  expect((await memory(request({ category: "unknown", content: "abc" }))).status).toBe(400);
  expect((await memory(request({ category: "general", content: "x".repeat(601) }))).status).toBe(400);
  const accepted = await memory(request({ category: "general", content: " abc " }));
  expect(accepted.status).toBe(201);
  expect((await accepted.json()).fact.content).toBe("abc");
});

it("requires a nonblank demo audit target", async () => {
  const response = await audit(request({ targetTenantId: "   " }));
  expect(response.status).toBe(400);
  expect((await response.json()).error.code).toBe("VALIDATION_ERROR");
});

it("parses optional demo replay IDs and trims them before deduplication", async () => {
  const first = await upgrade(request({}));
  expect(first.status).toBe(200);
  const { event } = await first.json();
  const replay = await upgrade(request({ replayEventId: " " + event.eventId + " " }));
  expect(replay.status).toBe(200);
  expect((await replay.json()).status).toBe("duplicate_ignored");
});
