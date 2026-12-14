-- supabase/tests/rls_isolation.sql
-- Automated PostgreSQL Row-Level Security (RLS) isolation verification suite.
-- Run with: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_isolation.sql

BEGIN;

-- Create a non-superuser role for testing if it does not exist.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rls_test_user') THEN
    CREATE ROLE rls_test_user NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO rls_test_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rls_test_user;
GRANT EXECUTE ON FUNCTION public.current_actor_user_id() TO rls_test_user;
GRANT EXECUTE ON FUNCTION public.auth_tenant_ids() TO rls_test_user;
GRANT EXECUTE ON FUNCTION public.auth_is_tenant_owner(TEXT) TO rls_test_user;

-- Seed two isolated tenants as migration owner (before switching role).
INSERT INTO public.tenants (id, slug, name, industry, plan, credit_limit, credits_used)
VALUES
  ('tenant-northstar', 'northstar-logistics', 'Northstar Logistics', 'Cold-Chain Freight', 'pro', 5000, 320),
  ('tenant-solstice', 'solstice-commerce', 'Solstice Commerce', 'D2C Retail', 'free', 50, 30)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.memberships (id, tenant_id, user_id, email, role)
VALUES
  ('mem-ns-owner', 'tenant-northstar', 'user-northstar-owner', 'owner@northstar.example', 'owner'),
  ('mem-ns-member', 'tenant-northstar', 'user-northstar-member', 'ops@northstar.example', 'member'),
  ('mem-sc-owner', 'tenant-solstice', 'user-solstice-owner', 'owner@solstice.example', 'owner')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.memory_facts (id, tenant_id, category, content, source, created_by)
VALUES
  ('fact-ns-rls', 'tenant-northstar', 'operations', 'Northstar maintains a 99.4% cold-chain SLA.', 'seed', 'user-northstar-owner'),
  ('fact-sc-rls', 'tenant-solstice', 'pricing', 'Solstice free shipping threshold is $75.', 'seed', 'user-solstice-owner')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.chat_threads (id, tenant_id, title, created_by)
VALUES
  ('thread-ns-rls', 'tenant-northstar', 'Q4 Carrier SLA Brief', 'user-northstar-owner'),
  ('thread-sc-rls', 'tenant-solstice', 'Holiday Promo Plan', 'user-solstice-owner')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.chat_messages (id, tenant_id, thread_id, role, content, credits_charged)
VALUES
  ('msg-ns-rls', 'tenant-northstar', 'thread-ns-rls', 'user', 'Draft SLA update', 10),
  ('msg-sc-rls', 'tenant-solstice', 'thread-sc-rls', 'user', 'Draft Solstice holiday copy', 10)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.usage_ledger (id, tenant_id, actor_user_id, action, credits_delta, balance_after)
VALUES
  ('led-ns-rls', 'tenant-northstar', 'user-northstar-owner', 'chat_completion', -10, 4680),
  ('led-sc-rls', 'tenant-solstice', 'user-solstice-owner', 'chat_completion', -10, 20)
ON CONFLICT (id) DO NOTHING;

-- Switch to non-superuser role with RLS enforced.
SET LOCAL ROLE rls_test_user;

-- Act as Tenant A (Northstar Owner).
SELECT set_config('app.current_user_id', 'user-northstar-owner', true);

-- TEST 1: Tenant A can read its own memory_facts, chat_messages, usage_ledger,
-- and sees ZERO rows belonging to Tenant B.
DO $$
DECLARE
  v_solstice_facts INT;
  v_northstar_facts INT;
  v_solstice_msgs INT;
  v_solstice_ledger INT;
BEGIN
  SELECT COUNT(*) INTO v_solstice_facts FROM public.memory_facts WHERE tenant_id = 'tenant-solstice';
  SELECT COUNT(*) INTO v_northstar_facts FROM public.memory_facts WHERE tenant_id = 'tenant-northstar';
  SELECT COUNT(*) INTO v_solstice_msgs FROM public.chat_messages WHERE tenant_id = 'tenant-solstice';
  SELECT COUNT(*) INTO v_solstice_ledger FROM public.usage_ledger WHERE tenant_id = 'tenant-solstice';

  IF v_solstice_facts <> 0 THEN
    RAISE EXCEPTION 'RLS FAILURE: Tenant A read % memory_facts from Tenant B', v_solstice_facts;
  END IF;
  IF v_northstar_facts = 0 THEN
    RAISE EXCEPTION 'RLS FAILURE: Tenant A could not read its own memory_facts';
  END IF;
  IF v_solstice_msgs <> 0 THEN
    RAISE EXCEPTION 'RLS FAILURE: Tenant A read % chat_messages from Tenant B', v_solstice_msgs;
  END IF;
  IF v_solstice_ledger <> 0 THEN
    RAISE EXCEPTION 'RLS FAILURE: Tenant A read % usage_ledger rows from Tenant B', v_solstice_ledger;
  END IF;
END $$;

-- TEST 2: Tenant A CANNOT insert into Tenant B's memory_facts.
DO $$
BEGIN
  INSERT INTO public.memory_facts (id, tenant_id, category, content, source, created_by)
  VALUES ('fact-attack', 'tenant-solstice', 'policy', 'Injected cross-tenant memory', 'manual', 'user-northstar-owner');
  RAISE EXCEPTION 'RLS FAILURE: Tenant A inserted into Tenant B memory_facts';
EXCEPTION
  WHEN insufficient_privilege THEN
    -- Expected RLS violation.
    NULL;
END $$;

-- TEST 3: Tenant A CANNOT insert into Tenant B's chat_messages or usage_ledger.
DO $$
BEGIN
  INSERT INTO public.chat_messages (id, tenant_id, thread_id, role, content, credits_charged)
  VALUES ('msg-attack', 'tenant-solstice', 'thread-sc-rls', 'user', 'Injected message', 0);
  RAISE EXCEPTION 'RLS FAILURE: Tenant A inserted into Tenant B chat_messages';
EXCEPTION
  WHEN insufficient_privilege THEN
    NULL;
END $$;

DO $$
BEGIN
  INSERT INTO public.usage_ledger (id, tenant_id, actor_user_id, action, credits_delta, balance_after)
  VALUES ('led-attack', 'tenant-solstice', 'user-northstar-owner', 'chat_completion', -50, 0);
  RAISE EXCEPTION 'RLS FAILURE: Tenant A inserted into Tenant B usage_ledger';
EXCEPTION
  WHEN insufficient_privilege THEN
    NULL;
END $$;

-- TEST 4: Tenant A CANNOT update or delete Tenant B's memory_facts (0 rows affected).
DO $$
DECLARE
  v_updated INT;
  v_deleted INT;
BEGIN
  UPDATE public.memory_facts SET content = 'Tampered' WHERE id = 'fact-sc-rls';
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 0 THEN
    RAISE EXCEPTION 'RLS FAILURE: Tenant A updated Tenant B memory_facts';
  END IF;

  DELETE FROM public.memory_facts WHERE id = 'fact-sc-rls';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted <> 0 THEN
    RAISE EXCEPTION 'RLS FAILURE: Tenant A deleted Tenant B memory_facts';
  END IF;
END $$;

-- TEST 5: Member role inside Tenant A CANNOT delete Tenant A's memory_facts (owner-only DELETE policy).
SELECT set_config('app.current_user_id', 'user-northstar-member', true);
DO $$
DECLARE
  v_deleted INT;
BEGIN
  DELETE FROM public.memory_facts WHERE id = 'fact-ns-rls';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted <> 0 THEN
    RAISE EXCEPTION 'RBAC FAILURE: Member deleted owner-protected memory_facts row';
  END IF;
END $$;

ROLLBACK;
