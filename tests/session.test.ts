import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { GET } from "@/app/api/memory/route";
import { POST as reset } from "@/app/api/demo/reset/route";
import { POST as probe } from "@/app/api/audit/isolation/route";
import { POST as upgrade } from "@/app/api/billing/demo-upgrade/route";
import { POST as webhook } from "@/app/api/billing/webhook/route";
import { workspace } from "@/lib/context";

const url = "http://127.0.0.1:54321";
const headers = { "x-user-role": "owner", "x-user-id": "other", "x-tenant-id": "fixture" };
const request = (token = "") => new Request(url, {
  headers: { ...headers, authorization: "Bearer " + token },
});

async function token(claims = {}) {
  const pair = await generateKeyPair("ES256");
  vi.stubEnv("WORKSPACE_JWT_PUBLIC_JWK", JSON.stringify(await exportJWK(pair.publicKey)));
  return new SignJWT({
    sub: "member-a", role: "authenticated", session_id: "session-a",
    aud: "authenticated", iss: url + "/auth/v1", exp: Math.floor(Date.now()/1000) + 60,
    ...claims,
  }).setProtectedHeader({ alg: "ES256" }).setIssuedAt().sign(pair.privateKey);
}

beforeEach(() => {
  vi.stubEnv("WORKSPACE_MODE", "authenticated");
  vi.stubEnv("WORKSPACE_SUPABASE_URL", url);
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_fixture");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected request"); }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("rejects missing or invalid sessions before data access", async () => {
  expect((await GET(request())).status).toBe(401);
  for (const claims of [
    { role: "service_role" }, { is_anonymous: true }, { exp: 1 },
    { aud: "other" }, { iss: "other" }, { session_id: "" },
  ]) expect((await GET(request(await token(claims)))).status).toBe(401);
  const wrongKey = await token();
  await token();
  expect((await GET(request(wrongKey))).status).toBe(401);
  expect(fetch).not.toHaveBeenCalled();
});

it("uses the session subject and the selected tenant membership, never caller role headers", async () => {
  const jwt = await token();
  vi.mocked(fetch).mockResolvedValueOnce(Response.json([{ role: "member" }]));
  const { actor } = await workspace(request(jwt));
  expect(actor).toEqual({ userId: "member-a", role: "member", tenantId: "fixture" });
  const [target, init] = vi.mocked(fetch).mock.calls[0];
  const params = new URL(String(target)).searchParams;
  expect(params.get("user_id")).toBe("eq.member-a");
  expect(params.get("tenant_id")).toBe("eq.fixture");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + jwt);
  vi.mocked(fetch).mockResolvedValueOnce(Response.json([]));
  expect((await GET(request(jwt))).status).toBe(403);
});

it("fails closed on partial configuration and disables demo operations", async () => {
  expect((await reset()).status).toBe(404);
  expect((await upgrade(request())).status).toBe(404);
  expect((await probe(request())).status).toBe(404);
  expect((await webhook(request())).status).toBe(503);
  vi.stubEnv("WORKSPACE_MODE", "");
  expect((await GET(request())).status).toBe(503);
  expect(fetch).not.toHaveBeenCalled();
});
