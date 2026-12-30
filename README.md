# Tenant AI Workspace

[![CI](https://github.com/srosalia/tenant-ai-workspace/actions/workflows/ci.yml/badge.svg)](https://github.com/srosalia/tenant-ai-workspace/actions/workflows/ci.yml)

A multi-tenant AI SaaS starter built with Next.js 15, TypeScript, PostgreSQL Row-Level Security (RLS), tenant memory, and Stripe metered billing.

Run the local demo with **zero API keys** and synthetic data. You can also configure Supabase, Stripe, Anthropic and OpenAI individually.

> This starter simulates identity. The [request context](src/lib/context.ts) reads tenant, user and role headers and defaults to owner when the role is missing or unrecognized. The [Supabase client](src/lib/supabase.ts) uses a server-side service-role key. Configuring it does not establish a verified user session. End-to-end authenticated tenant isolation remains unverified. Use synthetic data only.

## Architecture

```mermaid
flowchart LR
  UI["Next.js 15 SaaS UI<br/>Tenant Switcher + Role + Quota Meter"]
  API["App Router API<br/>/api/chat · /api/memory · /api/billing · /api/audit"]
  Guard["Tenant Scope & Role Guards<br/>assertTenantScope + assertOwnerRole"]
  Store["Repository Layer (src/lib/store.ts)<br/>Local Demo JSON OR Supabase service client"]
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

## Local Demo and External Integrations

Each external service falls back to a local sandbox when its env vars are blank. The top bar always shows the active mode.

| Capability | Local Demo Mode (Default) | Configured external integrations | Required Env Vars |
| --- | --- | --- | --- |
| **Database & Isolation** | Local JSON store (`.data/demo-store.json`) with `assertTenantScope()` and `assertOwnerRole()` | Supabase service client with application-level scope checks. See the separate SQL policies below. | `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` |
| **AI Completion & Memory** | Deterministic Demo AI that cites active tenant memory and extracts `Remember:` facts | Anthropic Claude Messages API or OpenAI Chat Completions | `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` |
| **Billing & Webhooks** | Local HMAC-SHA256 `Stripe-Signature` signing and checks with idempotent `billing_events` | Stripe Checkout Sessions and verified Stripe webhooks | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRO_PRICE_ID` |

Copy `.env.example` to `.env.local` to add live keys.

## Database Schema & SQL RLS Tests

- **Schema & Policies:** [`supabase/migrations/001_multi_tenant_schema.sql`](supabase/migrations/001_multi_tenant_schema.sql) creates `tenants`, `memberships`, `memory_facts`, `chat_threads`, `chat_messages`, `usage_ledger`, and `billing_events`. Every tenant table turns on `ENABLE` and `FORCE ROW LEVEL SECURITY` using `public.auth_tenant_ids()` and `public.auth_is_tenant_owner(tenant_id)`.
- **SQL isolation suite:** [The test](supabase/tests/rls_isolation.sql) checks the effective role, active RLS and visibility of own and foreign rows across all seven tables in both directions. Owner controls cover memory inserts, updates and deletes plus message, usage and billing inserts. The suite checks corresponding foreign operations and verifies that a member can read a fact but cannot delete it or insert a billing event.
- **CI coverage:** [CI](.github/workflows/ci.yml) runs a separate PostgreSQL 16 job alongside type checking, Vitest and the build. It applies the migration and seeds synthetic data as the database administrator. Policy assertions run under a temporary non-superuser role with `NOBYPASSRLS` and simulated identity via `app.current_user_id`. The transaction rolls back the role and fixtures. The [Vitest isolation tests](tests/isolation.test.ts) use an in-memory store. Neither test path verifies an authenticated API request.

Use an empty, disposable PostgreSQL database with an administrator role for setup. The migration persists in this database. The test rejects an existing `rls_test_user` or colliding fixture IDs.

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
- `POST /api/billing/checkout` — Owner-only Stripe Checkout or Demo Checkout session.
- `POST /api/billing/webhook` — HMAC-SHA256 signature check (`401` on bad/expired signature) and idempotent `checkout.session.completed` handler.
- `POST /api/billing/demo-upgrade` — Owner-only Demo Checkout helper that sends a signed webhook (supports `replayEventId`).
- `POST /api/audit/isolation` — Demonstrates an application-level `403` with redacted foreign IDs.
- `POST /api/demo/reset` — Restores Local Demo Store seed data.

## Verification Commands

```bash
npm run typecheck
npm test
npm run build
```

## License

MIT — see [LICENSE](LICENSE).
