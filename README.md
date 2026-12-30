# Tenant AI Workspace

[![CI](https://github.com/srosalia/tenant-ai-workspace/actions/workflows/ci.yml/badge.svg)](https://github.com/srosalia/tenant-ai-workspace/actions/workflows/ci.yml)

A multi-tenant AI SaaS starter built with Next.js 15, TypeScript, PostgreSQL Row-Level Security (RLS), tenant memory, and optional Stripe subscription billing with a fixed credit limit tracked by the app.

Run the zero-key demo with synthetic data. Its user and role switchers simulate identity. The separate authenticated mode verifies signed Supabase access tokens and resolves membership on each request.

> This is a starter for isolated testing. Use synthetic data only. The demo assumes a trusted local user. Keep it off public networks.

## Architecture

```mermaid
flowchart LR
  UI["Next.js 15 SaaS UI<br/>Tenant Switcher + Role + Quota Meter"]
  API["App Router API<br/>/api/chat · /api/memory · /api/billing · /api/audit"]
  Guard["Tenant Scope & Role Guards<br/>Session, membership and role checks"]
  Store["Repository Layer (src/lib/store.ts)<br/>Demo JSON or user-scoped PostgREST"]
  PG[("PostgreSQL / Supabase<br/>ENABLE + FORCE ROW LEVEL SECURITY")]
  AI["AI Engine (src/lib/ai.ts)<br/>Demo AI · Anthropic Claude · OpenAI"]
  Stripe["Billing Engine (src/lib/billing.ts)<br/>Signed Demo Webhook OR Stripe SDK"]

  UI --> API
  API --> Guard
  Guard --> Store
  Store --> PG
  API --> AI
  API --> Stripe
  Stripe -->|HMAC-SHA256 + Idempotent event_id| Store
```

## 10-Second Reviewer Walkthrough

Two seeded organizations let you try the application’s tenant and role checks:

| Organization | Tenant ID | Plan | Starting Credits | Purpose |
| --- | --- | --- | --- | --- |
| **Northstar Logistics** | `tenant-northstar` | Pro | 320 / 5,000 | Cold-chain B2B brand voice and ops memory |
| **Solstice Commerce** | `tenant-solstice` | Free | 30 / 50 | Separate retail memory and fast paywall test |

1. **Test isolation:** Switch between **Northstar Logistics** and **Solstice Commerce** in the top bar. Open **Tenant Memory**. Confirm each tenant sees only its own facts.
2. **Test memory extraction:** In **AI Workspace Chat**, send `Remember: our Q4 promo cap is 15%.` Multi-intent messages work too (save a fact and ask a question in one prompt). Confirm the fact saves only to the active tenant.
3. **Test metered quota (`402`):** Switch to **Solstice Commerce (Free)**. Send two messages (10 credits each) to reach `50 / 50`. Send a third message to trigger **HTTP 402 Payment Required**. Your unsent draft stays in the input box.
4. **Test signed upgrade & idempotency:** Open **Billing & Isolation Audit**. Click **Upgrade to Pro (`$49/mo`)** to run a signed HMAC-SHA256 `checkout.session.completed` webhook (`50 -> 5,000` credits). Then click **Replay Webhook** to confirm duplicate `event_id` delivery is safely ignored.
5. **Check the application guard (`403`):** In **Billing & Isolation Audit**, click **Run Cross-Tenant Isolation Check**. The [store](src/lib/store.ts) rejects the tenant mismatch before querying Supabase and redacts foreign record IDs. Switch to **Member** to check the owner-only guards for memory deletion and billing upgrades.

## Quickstart (Zero Keys Required)

### Option 1: Local Node.js

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Option 2: Docker Compose

```bash
docker compose up --build
```

Open [http://localhost:3000](http://localhost:3000).

## Authenticated workspace

Use a dedicated test project. The demo and authenticated paths have different trust boundaries.

1. Apply [001](supabase/migrations/001_multi_tenant_schema.sql) then [002](supabase/migrations/002_authenticated_workspace.sql) as a trusted schema administrator able to bypass forced RLS for the security-definer functions. The second migration requires the Supabase roles `anon`, `authenticated` and `service_role`. It changes grants and replaces simulated SQL identity with the verified PostgREST subject. Keep the REST gateway private to the intended project and configure it to validate tokens for the same issuer and audience.
2. Provision test users separately and map their exact Auth subject IDs to `memberships.user_id` in each permitted tenant. Only a trusted administrator manages membership. The demo seed IDs are unrelated to Auth accounts.
3. Configure [the environment](.env.example) with `WORKSPACE_MODE=authenticated`, `WORKSPACE_SUPABASE_URL`, an `sb_publishable_` key in `SUPABASE_PUBLISHABLE_KEY`, and a single ES256 public JWK as JSON in `WORKSPACE_JWT_PUBLIC_JWK`. Use the project’s public P-256 signing key, never a private key. Rotate the pin with the issuer. The URL must use HTTPS except on loopback. Missing configuration fails closed.
4. For chat, provision an independent high-entropy server-only `WORKSPACE_CHAT_SECRET` (at least 32 characters). Use a parameterized administrator connection to insert its digest with `INSERT INTO workspace_private.chat_writer(digest) VALUES (sha256(convert_to($1, 'UTF8')))`. Keep this schema outside the exposed REST schemas. The RPC requires both an authenticated member and this credential so clients cannot supply their own assistant replies. Keep request bodies and secrets out of logs.
5. Sign in with an existing test account. The browser holds the session in memory. Sign in again on reload or expiry. API clients send `Authorization: Bearer <access token>`. Discover switcher options with `GET /api/tenants`, then supply `x-tenant-id` on workspace calls. [Session verification](src/lib/supabase.ts) checks the signature, issuer, audience, expiry, role and required session claims. The server ignores caller-supplied user and role headers. Removing a membership denies the next request. Offline signature verification cannot detect early token revocation while the token remains valid.

The request client uses the user token for RLS. The switcher lists accessible organizations. Chat writes recheck membership and thread ownership, charge 10 credits and persist the exchange, extracted facts and usage entry in one database transaction. The database serializes competing charges. Demo reset, audit simulation and demo upgrades are unavailable in authenticated mode.

Use synthetic credentials only. The demo rejects configured database, AI and payment secrets. Replace the former `NEXT_PUBLIC_SUPABASE_URL` setting with `WORKSPACE_SUPABASE_URL` for authenticated mode. Billing stays disabled in authenticated mode unless the server has Stripe credentials, a separate webhook secret, the server-only service role JWT and a configured app URL. Only the signed webhook path uses the service credential. The credential itself retains platform privileges. Keep it server-only. The upgrade transaction accepts a paid USD 49 subscription and deduplicates event IDs. The application supports a fixed 5,000-credit plan. AI provider keys enable external processing, including tenant context.

## Database Schema & SQL RLS Tests

- **Schema & Policies:** [`supabase/migrations/001_multi_tenant_schema.sql`](supabase/migrations/001_multi_tenant_schema.sql) creates `tenants`, `memberships`, `memory_facts`, `chat_threads`, `chat_messages`, `usage_ledger`, and `billing_events`. Every tenant table turns on `ENABLE` and `FORCE ROW LEVEL SECURITY` using `public.auth_tenant_ids()` and `public.auth_is_tenant_owner(tenant_id)`.
- **SQL isolation suite:** [The test](supabase/tests/rls_isolation.sql) checks the effective role, active RLS and visibility of own and foreign rows across all seven tables in both directions. Owner controls cover memory inserts, updates and deletes plus message, usage and billing inserts. The suite checks corresponding foreign operations and verifies that a member can read a fact but cannot delete it or insert a billing event.
- **CI coverage:** [CI](.github/workflows/ci.yml) runs a separate PostgreSQL 16 job alongside type checking, Vitest and the build. It applies the migration and seeds synthetic data as the database administrator. Policy assertions run under a temporary non-superuser role with `NOBYPASSRLS` and simulated identity via `app.current_user_id`. The transaction rolls back the role and fixtures. The [Vitest isolation tests](tests/isolation.test.ts) use an in-memory store. CI also applies 002 after the 001 policy fixture. Unit tests exercise signed synthetic tokens with mocked membership responses.

### Synthetic authenticated integration coverage

The [HTTP suite](tests/integration/isolation.mjs) starts the built Next.js server and a PostgREST gateway on runner loopback against the disposable PostgreSQL service after migration 002. The test runner signs short-lived ES256 bearer tokens with a new keypair on each run. The app and gateway independently verify them. The [fixtures](tests/integration/fixtures.sql) give the gateway a non-inheriting login and seed synthetic memberships. Only test setup and assertions use the administrator connection.

The suite checks missing and expired tokens, spoofed role headers, both directions of visibility, dual membership, concurrent reads, revocation, restricted database writes and disabled demo routes. It checks committed state after a deliberately failed ledger write, a successful member chat, competing requests for the last credits and duplicate signed webhook deliveries.

This covers token verification through API routes and RLS. The fixture issuer replaces interactive Supabase Auth. Browser login, refresh, hosted infrastructure, live AI and live payments are outside this test. The integration runner is for the isolated Linux Actions job only.

For the standalone 001 fixture, before applying 002, use an empty, disposable PostgreSQL database with an administrator role for setup. The migration persists in this database. The test rejects an existing `rls_test_user` or colliding fixture IDs.

```bash
psql -X "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/001_multi_tenant_schema.sql
psql -X "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_isolation.sql
```

## API Endpoints

- `GET /api/workspace` — Active tenant summary, switcher metadata, and runtime modes.
- `GET /api/memory` & `POST /api/memory` — List or add tenant-scoped memory facts.
- `DELETE /api/memory/[id]` — Owner-only, tenant-scoped delete (`403` for cross-tenant IDs or `member` role).
- `GET /api/chat` & `POST /api/chat` — Quota-checked (`402`) chat with tenant memory and fact extraction.
- `GET /api/billing` — Plan, credit usage ledger, and verified billing events.
- `POST /api/billing/checkout` — Owner-only checkout when enabled.
- `POST /api/billing/webhook` — HMAC-SHA256 signature check (`401` on bad/expired signature) and idempotent `checkout.session.completed` handler.
- `POST /api/billing/demo-upgrade` — Demo only. Owner-only Demo Checkout helper that sends a signed webhook (supports `replayEventId`).
- `POST /api/audit/isolation` — Demo only. Demonstrates an application-level `403` with redacted foreign IDs.
- `POST /api/demo/reset` — Demo only. Restores Local Demo Store seed data.

## Verification Commands

```bash
npm run typecheck
npm test
npm run build
```

## License

MIT — see [LICENSE](LICENSE).
