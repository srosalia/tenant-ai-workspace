// Linux Actions runner. Both child services bind to loopback, with no inherited app keys.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const port = process.env.TEST_PGPORT;
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.match(port ?? "", /^\d{4,5}$/);
const app = "http://127.0.0.1:3180";
const rest = "http://127.0.0.1:3181";
const secret = () => randomBytes(32).toString("hex");
const writer = secret(), gateway = secret(), webhook = secret();
const pair = await generateKeyPair("ES256");
const jwk = JSON.stringify({ ...await exportJWK(pair.publicKey), alg: "ES256", use: "sig", kid: "fixture" });
const sql = (input) => execFileSync("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1"], {
  input, encoding: "utf8", env: {
    PATH: process.env.PATH, PGHOST: "127.0.0.1", PGPORT: port, PGDATABASE: "isolation_test",
    PGUSER: "postgres", PGPASSWORD: "disposable-ci-only",
  },
}).trim();
const sign = (sub, claims = {}) => new SignJWT({
  sub, role: "authenticated", session_id: randomUUID(), aud: "authenticated",
  iss: app + "/auth/v1", exp: Math.floor(Date.now()/1000) + 600, ...claims,
}).setIssuedAt().setProtectedHeader({ alg: "ES256", kid: "fixture" }).sign(pair.privateKey);

async function ready(url) {
  for (let i = 0; i < 60; i++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (response && response.status < 500) return;
    await sleep(500);
  }
  throw new Error("Local service unavailable: " + url);
}

async function request(path, token, tenant, options = {}) {
  const res = await fetch((options.direct ? rest : app + "/api") + path, {
    redirect: "error", signal: AbortSignal.timeout(10000),
    method: options.method ?? (options.body ? "POST" : "GET"),
    headers: {
      "content-type": "application/json",
      ...(token && { authorization: "Bearer " + token }),
      ...(tenant && { "x-tenant-id": tenant }),
      ...options.headers,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const body = await res.text();
  assert.equal(res.status, options.status ?? 200, path + " returned " + res.status);
  return body ? JSON.parse(body) : null;
}

const state = () => sql(`
  SELECT credits_used,
    (SELECT count(*) FROM public.chat_messages WHERE tenant_id='a'),
    (SELECT count(*) FROM public.memory_facts WHERE tenant_id='a'),
    (SELECT count(*) FROM public.usage_ledger WHERE tenant_id='a')
  FROM public.tenants WHERE id='a'`);

async function checks() {
  const [alice, bob, member, dual] = await Promise.all(
    ["alice","bob","member","dual"].map(id => sign(id))
  );
  for (const token of [null, "invalid", await sign("alice", { exp: 1 }),
    await sign("alice", { aud: "different" }), await sign("alice", { iss: "different" })]) {
    await request("/workspace", token, "a", { status: 401 });
  }
  await request("/memory_facts", await sign("alice", { exp: 1 }), null, { direct: true, status: 401 });
  const ownRows = await request("/memory_facts?select=id", alice, null, { direct: true });
  assert.deepEqual(ownRows, [{ id: "fact-a" }]);
  await request("/workspace", alice, null, { status: 400 });
  await request("/workspace", await sign("outsider"), "a", { status: 403 });
  const headers = { "x-user-role": "owner", "x-user-id": "alice" };
  const actor = (await request("/workspace", member, "a", { headers })).actor;
  assert.deepEqual(actor, { tenantId: "a", role: "member", userId: "member" });
  for (const path of ["/demo/reset","/billing/demo-upgrade","/audit/isolation"]) {
    await request(path, alice, "a", { body: {}, status: 404 });
  }
  await request("/billing/checkout", member, "a", { headers, body: {}, status: 403 });
  console.log("Session checks, demo boundaries and role derivation passed");

  for (const [token, own, other] of [[alice,"a","b"], [bob,"b","a"]]) {
    assert.deepEqual((await request("/tenants", token)).tenants.map(t => t.id), [own]);
    await request("/memory", token, other, { status: 403 });
    await request("/memory/fact-" + other, token, own, { method: "DELETE", status: 404 });
    await request("/chat", token, own, {
      body: { threadId: "thread-" + other, prompt: "Remember: denied fact." }, status: 404,
    });
    assert.deepEqual(await request("/memory_facts?tenant_id=eq." + other, token, null,
      { direct: true }), []);
  }
  const tenants = (await request("/tenants", dual)).tenants.map(t => t.id).sort();
  assert.deepEqual(tenants, ["a","b"]);
  await Promise.all(Array.from({ length: 12 }, async (_, i) => {
    const id = i % 2 ? "a" : "b";
    const token = i % 3 ? dual : id === "a" ? alice : bob;
    const { facts } = await request("/memory", token, id);
    assert.deepEqual(facts.map(f => f.id), ["fact-" + id]);
  }));
  await request("/memory/fact-b", dual, "a", { method: "DELETE", status: 404 });
  await request("/memory/fact-a", dual, "a", { method: "DELETE", status: 403 });
  const { fact } = await request("/memory", dual, "b", {
    body: { category: "general", content: "Temporary synthetic note" }, status: 201,
  });
  assert.equal(fact.createdBy, "dual");
  await request("/memory/" + fact.id, dual, "b", { method: "DELETE" });
  assert.equal(sql("SELECT count(*) FROM public.memory_facts"), "2");
  console.log("Both tenant directions, dual membership, concurrent reads and owner controls passed");

  const direct = { direct: true, status: 403 };
  await request("/memberships?user_id=eq.member", member, null, {
    ...direct, method: "PATCH", body: { role: "owner" },
  });
  await request("/tenants?id=eq.a", alice, null, { ...direct, method: "PATCH", body: { credits_used: 0 } });
  await request("/usage_ledger", member, null, { ...direct, body: {
    id: "fixture", tenant_id: "a", actor_user_id: "member", action: "quota_reset",
    balance_after: 10, credits_delta: 10,
  } });
  await request("/billing_events", alice, null, { ...direct, body: {
    id: "synthetic", tenant_id: "a", event_id: "synthetic", event_type: "fixture", provider: "stripe",
  } });
  await request("/rpc/workspace_upgrade", alice, null, { ...direct, body: { p_input: { tenantId: "a" } } });
  await request("/rpc/workspace_chat", member, null, { ...direct, body: {
    p_tenant: "a", p_writer: "wrong", p_input: { threadId: "thread-a" },
  } });
  assert.equal(state(), "0|0|1|0");
  console.log("Direct grants and chat writer boundary passed");

  // Force a failure after quota, fact and message writes, then prove rollback.
  sql("ALTER TABLE public.usage_ledger ADD CONSTRAINT fixture_failure CHECK (action <> 'chat_completion')");
  const body = { threadId: "thread-a", prompt: "Remember: fixture limit is ten." };
  await request("/chat", member, "a", { body, status: 500 });
  assert.equal(state(), "0|0|1|0");
  sql("ALTER TABLE public.usage_ledger DROP CONSTRAINT fixture_failure");
  const chat = await request("/chat", member, "a", { body, status: 201 });
  assert.equal(chat.ledgerEntry.actorUserId, "member");
  assert.equal(chat.ledgerEntry.creditsDelta, -10);
  assert.equal(chat.provider, "demo");
  assert.equal(state(), "10|2|2|1");
  const compete = () => fetch(app + "/api/chat", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + member,
      "x-tenant-id": "a" }, body: JSON.stringify({ prompt: "Summarize the fixture" }),
  }).then(r => r.status);
  assert.deepEqual((await Promise.all([compete(), compete()])).sort(), [201,402]);
  assert.equal(state(), "20|4|2|2");
  assert.equal(sql("SELECT credits_used FROM public.tenants WHERE id='b'"), "0");
  for (const tenant of ["a", "b"]) {
    const { messages } = await request("/chat", dual, tenant);
    const { usageLedger } = await request("/billing", dual, tenant);
    assert.equal(messages.length, tenant === "a" ? 4 : 0);
    assert.equal(usageLedger.length, tenant === "a" ? 2 : 0);
    assert.ok([...messages, ...usageLedger].every(row => row.tenantId === tenant));
  }
  sql("DELETE FROM public.memberships WHERE user_id='member'");
  await request("/memory", member, "a", { status: 403 });
  assert.deepEqual(await request("/memory_facts", member, null, { direct: true }), []);
  console.log("Atomic chat rollback, member charge, final-credit race and membership revocation passed");

  const event = { id: "evt_synthetic", type: "checkout.session.completed", data: { object: {
    id: "cs_synthetic", payment_status: "paid", mode: "subscription", currency: "usd",
    amount_total: 4900, subscription: "sub_synthetic", metadata: { tenantId: "b", plan: "pro" },
  } } };
  await request("/billing/webhook", null, null, { body: event, status: 401 });
  const now = Math.floor(Date.now()/1000);
  const mac = createHmac("sha256", webhook).update(now + "." + JSON.stringify(event)).digest("hex");
  const deliver = () => request("/billing/webhook", null, null, {
    body: event, headers: { "stripe-signature": "t=" + now + ",v1=" + mac },
  }).then(r => r.status);
  assert.deepEqual((await Promise.all([deliver(), deliver()])).sort(), ["duplicate_ignored","upgraded"]);
  assert.equal(sql("SELECT count(*) FROM public.billing_events WHERE tenant_id='b'"), "1");
  assert.equal(sql("SELECT count(*) FROM public.usage_ledger WHERE tenant_id='b' AND action='plan_upgrade_grant'"), "1");
  assert.equal(state(), "20|4|2|2");
  console.log("Synthetic signed webhook and concurrent replay passed");
}

sql(`\\set writer ${writer}
\\set gateway_password ${gateway}
\\i tests/integration/fixtures.sql`);
const name = "gateway-" + randomUUID();
const docker = (...args) => execFileSync("docker", args, { stdio: "inherit" });
let server;
try {
  docker("run", "--rm", "-d", "--name", name, "--network", "host",
    "-e", "PGRST_SERVER_HOST=127.0.0.1", "-e", "PGRST_SERVER_PORT=3181",
    "-e", "PGRST_DB_URI=postgres://test_gateway:" + gateway + "@127.0.0.1:" + port + "/isolation_test",
    "-e", "PGRST_DB_ANON_ROLE=anon", "-e", "PGRST_JWT_AUD=authenticated",
    "-e", "PGRST_JWT_SECRET=" + jwk, "postgrest/postgrest:v12.2.3");
  server = spawn(process.execPath, [".next/standalone/server.js"], {
    stdio: "inherit", env: {
      PATH: process.env.PATH, HOSTNAME: "127.0.0.1", PORT: "3180", NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1", WORKSPACE_MODE: "authenticated", WORKSPACE_SUPABASE_URL: app,
      WORKSPACE_REST_URL: rest, WORKSPACE_JWT_PUBLIC_JWK: jwk, WORKSPACE_CHAT_SECRET: writer,
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic", NEXT_PUBLIC_APP_URL: app,
      SUPABASE_SERVICE_ROLE_KEY: await sign("webhook", { role: "service_role" }),
      STRIPE_SECRET_KEY: "synthetic-unused", STRIPE_WEBHOOK_SECRET: webhook,
    },
  });
  await Promise.all([ready(rest), ready(app + "/api/workspace")]);
  await checks();
} finally {
  server?.kill();
  docker("rm", "-f", name);
}
