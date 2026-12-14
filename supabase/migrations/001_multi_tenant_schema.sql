-- 001_multi_tenant_schema.sql
-- Multi-Tenant AI SaaS schema with strict PostgreSQL Row-Level Security (RLS).
-- Every tenant-scoped table enables and forces RLS so isolation holds at the database layer.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.tenants (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  industry TEXT NOT NULL DEFAULT 'general',
  plan TEXT NOT NULL CHECK (plan IN ('free', 'pro')) DEFAULT 'free',
  credit_limit INTEGER NOT NULL CHECK (credit_limit >= 0) DEFAULT 50,
  credits_used INTEGER NOT NULL CHECK (credits_used >= 0) DEFAULT 0,
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.memberships (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.memory_facts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('brand_voice', 'operations', 'pricing', 'policy', 'general')),
  content TEXT NOT NULL CHECK (char_length(trim(content)) > 0),
  source TEXT NOT NULL CHECK (source IN ('seed', 'manual', 'chat_extracted')) DEFAULT 'manual',
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.chat_threads (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, tenant_id)
);

CREATE TABLE IF NOT EXISTS public.chat_messages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  provider TEXT,
  applied_memory_ids TEXT[] NOT NULL DEFAULT '{}',
  extracted_memory_ids TEXT[] NOT NULL DEFAULT '{}',
  credits_charged INTEGER NOT NULL CHECK (credits_charged >= 0) DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (thread_id, tenant_id) REFERENCES public.chat_threads (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.usage_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  actor_user_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('chat_completion', 'plan_upgrade_grant', 'quota_reset')),
  credits_delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.billing_events (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'demo_stripe')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0) DEFAULT 0,
  credits_granted INTEGER NOT NULL CHECK (credits_granted >= 0) DEFAULT 0,
  signature_verified BOOLEAN NOT NULL DEFAULT FALSE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for tenant-scoped queries
CREATE INDEX IF NOT EXISTS idx_memberships_user_tenant ON public.memberships (user_id, tenant_id);
CREATE INDEX IF NOT EXISTS idx_memory_facts_tenant ON public.memory_facts (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_threads_tenant ON public.chat_threads (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_tenant_thread ON public.chat_messages (tenant_id, thread_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_tenant ON public.usage_ledger (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_billing_events_tenant ON public.billing_events (tenant_id, processed_at DESC);

-- ---------------------------------------------------------------------------
-- 2. RLS Helper Functions
-- ---------------------------------------------------------------------------

-- Reads actor user ID from Supabase JWT claims or local PostgreSQL session variable.
CREATE OR REPLACE FUNCTION public.current_actor_user_id()
RETURNS TEXT
LANGUAGE SQL
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.sub', true), ''),
    NULLIF(current_setting('app.current_user_id', true), '')
  );
$$;

-- Returns all tenant IDs the authenticated actor belongs to.
-- SECURITY DEFINER avoids recursive RLS evaluation on public.memberships.
CREATE OR REPLACE FUNCTION public.auth_tenant_ids()
RETURNS SETOF TEXT
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT m.tenant_id
  FROM public.memberships m
  WHERE m.user_id = public.current_actor_user_id();
$$;

-- Returns true if the authenticated actor is an owner of target_tenant_id.
CREATE OR REPLACE FUNCTION public.auth_is_tenant_owner(target_tenant_id TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.memberships m
    WHERE m.tenant_id = target_tenant_id
      AND m.user_id = public.current_actor_user_id()
      AND m.role = 'owner'
  );
$$;

-- ---------------------------------------------------------------------------
-- 3. Enable and Force Row-Level Security on All Tenant-Scoped Tables
-- ---------------------------------------------------------------------------

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;

ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memberships FORCE ROW LEVEL SECURITY;

ALTER TABLE public.memory_facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memory_facts FORCE ROW LEVEL SECURITY;

ALTER TABLE public.chat_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_threads FORCE ROW LEVEL SECURITY;

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages FORCE ROW LEVEL SECURITY;

ALTER TABLE public.usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usage_ledger FORCE ROW LEVEL SECURITY;

ALTER TABLE public.billing_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_events FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 4. Strict SELECT / INSERT / UPDATE / DELETE Policies
-- ---------------------------------------------------------------------------

-- tenants
DROP POLICY IF EXISTS tenants_select_member ON public.tenants;
CREATE POLICY tenants_select_member ON public.tenants
  FOR SELECT
  USING (id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS tenants_update_owner ON public.tenants;
CREATE POLICY tenants_update_owner ON public.tenants
  FOR UPDATE
  USING (public.auth_is_tenant_owner(id))
  WITH CHECK (public.auth_is_tenant_owner(id));

-- memberships
DROP POLICY IF EXISTS memberships_select_tenant ON public.memberships;
CREATE POLICY memberships_select_tenant ON public.memberships
  FOR SELECT
  USING (tenant_id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS memberships_insert_owner ON public.memberships;
CREATE POLICY memberships_insert_owner ON public.memberships
  FOR INSERT
  WITH CHECK (public.auth_is_tenant_owner(tenant_id));

DROP POLICY IF EXISTS memberships_update_owner ON public.memberships;
CREATE POLICY memberships_update_owner ON public.memberships
  FOR UPDATE
  USING (public.auth_is_tenant_owner(tenant_id))
  WITH CHECK (public.auth_is_tenant_owner(tenant_id));

DROP POLICY IF EXISTS memberships_delete_owner ON public.memberships;
CREATE POLICY memberships_delete_owner ON public.memberships
  FOR DELETE
  USING (public.auth_is_tenant_owner(tenant_id));

-- memory_facts
DROP POLICY IF EXISTS memory_facts_select_tenant ON public.memory_facts;
CREATE POLICY memory_facts_select_tenant ON public.memory_facts
  FOR SELECT
  USING (tenant_id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS memory_facts_insert_tenant ON public.memory_facts;
CREATE POLICY memory_facts_insert_tenant ON public.memory_facts
  FOR INSERT
  WITH CHECK (tenant_id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS memory_facts_update_tenant ON public.memory_facts;
CREATE POLICY memory_facts_update_tenant ON public.memory_facts
  FOR UPDATE
  USING (tenant_id IN (SELECT public.auth_tenant_ids()))
  WITH CHECK (tenant_id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS memory_facts_delete_owner ON public.memory_facts;
CREATE POLICY memory_facts_delete_owner ON public.memory_facts
  FOR DELETE
  USING (public.auth_is_tenant_owner(tenant_id));

-- chat_threads
DROP POLICY IF EXISTS chat_threads_select_tenant ON public.chat_threads;
CREATE POLICY chat_threads_select_tenant ON public.chat_threads
  FOR SELECT
  USING (tenant_id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS chat_threads_insert_tenant ON public.chat_threads;
CREATE POLICY chat_threads_insert_tenant ON public.chat_threads
  FOR INSERT
  WITH CHECK (tenant_id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS chat_threads_update_tenant ON public.chat_threads;
CREATE POLICY chat_threads_update_tenant ON public.chat_threads
  FOR UPDATE
  USING (tenant_id IN (SELECT public.auth_tenant_ids()))
  WITH CHECK (tenant_id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS chat_threads_delete_owner ON public.chat_threads;
CREATE POLICY chat_threads_delete_owner ON public.chat_threads
  FOR DELETE
  USING (public.auth_is_tenant_owner(tenant_id));

-- chat_messages
DROP POLICY IF EXISTS chat_messages_select_tenant ON public.chat_messages;
CREATE POLICY chat_messages_select_tenant ON public.chat_messages
  FOR SELECT
  USING (tenant_id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS chat_messages_insert_tenant ON public.chat_messages;
CREATE POLICY chat_messages_insert_tenant ON public.chat_messages
  FOR INSERT
  WITH CHECK (tenant_id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS chat_messages_update_owner ON public.chat_messages;
CREATE POLICY chat_messages_update_owner ON public.chat_messages
  FOR UPDATE
  USING (public.auth_is_tenant_owner(tenant_id))
  WITH CHECK (public.auth_is_tenant_owner(tenant_id));

DROP POLICY IF EXISTS chat_messages_delete_owner ON public.chat_messages;
CREATE POLICY chat_messages_delete_owner ON public.chat_messages
  FOR DELETE
  USING (public.auth_is_tenant_owner(tenant_id));

-- usage_ledger (append-only for tenant actors)
DROP POLICY IF EXISTS usage_ledger_select_tenant ON public.usage_ledger;
CREATE POLICY usage_ledger_select_tenant ON public.usage_ledger
  FOR SELECT
  USING (tenant_id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS usage_ledger_insert_tenant ON public.usage_ledger;
CREATE POLICY usage_ledger_insert_tenant ON public.usage_ledger
  FOR INSERT
  WITH CHECK (tenant_id IN (SELECT public.auth_tenant_ids()));

-- billing_events (readable by tenant members, writable only by tenant owners or service role)
DROP POLICY IF EXISTS billing_events_select_tenant ON public.billing_events;
CREATE POLICY billing_events_select_tenant ON public.billing_events
  FOR SELECT
  USING (tenant_id IN (SELECT public.auth_tenant_ids()));

DROP POLICY IF EXISTS billing_events_insert_owner ON public.billing_events;
CREATE POLICY billing_events_insert_owner ON public.billing_events
  FOR INSERT
  WITH CHECK (public.auth_is_tenant_owner(tenant_id));
