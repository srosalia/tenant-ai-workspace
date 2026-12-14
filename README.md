# Tenant AI Workspace

A multi-tenant AI SaaS starter built with Next.js 15, TypeScript, PostgreSQL Row-Level Security (RLS), persistent tenant memory, and Stripe metered billing.

Run it immediately with **zero API keys** in Local Demo Mode, or connect live Supabase, Stripe, Anthropic, and OpenAI credentials with environment variables.

## Architecture

```mermaid
flowchart LR
  UI["Next.js 15 SaaS UI<br/>Tenant Switcher + Role + Quota Meter"]
  API["App Router API<br/>/api/chat · /api/memory · /api/billing · /api/audit"]
  Guard["Tenant Scope & Role Guards<br/>assertTenantScope + assertOwnerRole"]
  Store["Repository Layer (src/lib/store.ts)<br/>Local Demo JSON OR Supabase RLS"]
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

The workspace ships with two seeded organizations so you can verify multi-tenant isolation right away:

| Organization | Tenant ID | Plan | Starting Credits | Purpose |
| --- | --- | --- | --- | --- |
| **Northstar Logistics** | `tenant-northstar` | Pro | 320 / 5,000 | Cold-chain B2B brand voice and ops memory |
| **Solstice Commerce** | `tenant-solstice` | Free | 30 / 50 | Separate retail memory + fast quota paywall test |

1. **Test isolation:** Switch between **Northstar Logistics** and **Solstice Commerce** in the top bar. Open **Tenant Memory** to confirm each tenant sees only its own facts.
2. **Test memory extraction:** In **AI Workspace Chat**, send `Remember: our Q4 promo cap is 15%.` Confirm the fact saves only to the active tenant and appears in replies.
3. **Test metered quota (`402`):** Switch to **Solstice Commerce (Free)**. Send two messages (10 credits each) to reach `50 / 50`. Send a third message to trigger **HTTP 402 Payment Required**.
4. **Test signed upgrade & idempotency:** Open **Billing & Isolation Audit**, click **Upgrade to Pro (\$49/mo)** to run a signed HMAC-SHA256 `checkout.session.completed` webhook (`50 -> 5,000` credits), then click **Replay Webhook** to verify duplicate `event_id` delivery is safely ignored.
5. **Test live cross-tenant audit (`403`):** Click **Run Cross-Tenant Isolation Check** to send a cross-tenant read/delete probe and view the HTTP `403 Forbidden` proof. Switch the top-bar role to **Member** to verify owner-only RBAC guards on memory deletion and billing upgrades.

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

## Live Mode vs. Local Demo Mode

Every external service falls back cleanly to a local sandbox when its environment variables are blank. The top bar displays the active runtime mode honestly at all times.

| Capability | Local Demo Mode (Default) | Live Production Mode | Required Env Vars |
| --- | --- | --- | --- |
| **Database & Isolation** | Local JSON store (`.data/demo-store.json`) enforcing `assertTenantScope()` and `assertOwnerRole()` | Supabase PostgreSQL with `ENABLE` + `FORCE ROW LEVEL SECURITY` | `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` |
| **AI Completion & Memory** | Deterministic Demo AI that cites active tenant memory and extracts `Remember:` facts | Anthropic Claude Messages API or OpenAI Chat Completions | `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` |
| **Billing & Webhooks** | Signs and verifies genuine HMAC-SHA256 `Stripe-Signature` headers locally with idempotent `billing_events` | Stripe Checkout Sessions + verified Stripe webhooks | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRO_PRICE_ID` |

Copy `.env.example` to `.env.local` to configure live credentials.

## Database Schema & SQL RLS Tests

- **Schema & Policies:** [`supabase/migrations/001_multi_tenant_schema.sql`](supabase/migrations/001_multi_tenant_schema.sql) defines `tenants`, `memberships`, `memory_facts`, `chat_threads`, `chat_messages`, `usage_ledger`, and `billing_events`. Every tenant-scoped table enables and forces Row-Level Security using `public.auth_tenant_ids()` and `public.auth_is_tenant_owner(tenant_id)`.
- **Automated SQL Isolation Suite:** [`supabase/tests/rls_isolation.sql`](supabase/tests/rls_isolation.sql) runs as a non-superuser role (`NOBYPASSRLS`) inside a rolled-back transaction and proves Tenant A cannot `SELECT`, `INSERT`, `UPDATE`, or `DELETE` Tenant B rows, and that `member` users cannot delete owner-protected facts.

Run the SQL test suite against a PostgreSQL or Supabase database:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/001_multi_tenant_schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_isolation.sql
```

## API Endpoints

- `GET /api/workspace` — Active tenant summary, tenant switcher metadata, and runtime modes.
- `GET /api/memory` & `POST /api/memory` — List or create tenant-scoped memory facts.
- `DELETE /api/memory/[id]` — Owner-only, tenant-scoped memory deletion (`403` on cross-tenant ID or `member` role).
- `GET /api/chat` & `POST /api/chat` — Quota-checked (`402`) AI chat using tenant memory and automatic fact extraction.
- `GET /api/billing` — Active tenant plan, credit usage ledger, and verified billing events.
- `POST /api/billing/checkout` — Owner-only Stripe Checkout or Demo Checkout session creation.
- `POST /api/billing/webhook` — HMAC-SHA256 signature verification (`401` on invalid/expired signature) and idempotent `checkout.session.completed` processing.
- `POST /api/billing/demo-upgrade` — Owner-only Demo Checkout helper that dispatches a signed webhook payload (supports `replayEventId` for idempotency checks).
- `POST /api/audit/isolation` — Live cross-tenant access probe returning structured HTTP `403` proof.
- `POST /api/demo/reset` — Restores Local Demo Store seed data.

## Verification Commands

```bash
npm run typecheck
npm test
npm run build
```

## License

MIT — see [LICENSE](LICENSE).
