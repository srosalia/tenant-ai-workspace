-- supabase/tests/rls_isolation.sql
-- Automated PostgreSQL Row-Level Security (RLS) isolation verification suite.
-- Run with: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_isolation.sql

BEGIN;

-- Fail on a pre-existing role or fixture collision. Use a disposable database.
CREATE ROLE rls_test_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;

GRANT USAGE ON SCHEMA public TO rls_test_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rls_test_user;
GRANT EXECUTE ON FUNCTION public.current_actor_user_id() TO rls_test_user;
GRANT EXECUTE ON FUNCTION public.auth_tenant_ids() TO rls_test_user;
GRANT EXECUTE ON FUNCTION public.auth_is_tenant_owner(TEXT) TO rls_test_user;

-- Seed two isolated tenants as migration owner (before switching role).
INSERT INTO public.tenants (id, slug, name, industry, plan, credit_limit, credits_used)
VALUES
  ('tenant-northstar', 'northstar-logistics', 'Northstar Logistics', 'Cold-Chain Freight', 'pro', 5000, 320),
  ('tenant-solstice', 'solstice-commerce', 'Solstice Commerce', 'D2C Retail', 'free', 50, 30);

INSERT INTO public.memberships (id, tenant_id, user_id, email, role)
VALUES
  ('mem-ns-owner', 'tenant-northstar', 'user-northstar-owner', 'owner@northstar.example', 'owner'),
  ('mem-ns-member', 'tenant-northstar', 'user-northstar-member', 'ops@northstar.example', 'member'),
  ('mem-sc-owner', 'tenant-solstice', 'user-solstice-owner', 'owner@solstice.example', 'owner');

INSERT INTO public.memory_facts (id, tenant_id, category, content, source, created_by)
VALUES
  ('fact-ns-rls', 'tenant-northstar', 'operations', 'Northstar maintains a 99.4% cold-chain SLA.', 'seed', 'user-northstar-owner'),
  ('fact-sc-rls', 'tenant-solstice', 'pricing', 'Solstice free shipping threshold is $75.', 'seed', 'user-solstice-owner');

INSERT INTO public.chat_threads (id, tenant_id, title, created_by)
VALUES
  ('thread-ns-rls', 'tenant-northstar', 'Q4 Carrier SLA Brief', 'user-northstar-owner'),
  ('thread-sc-rls', 'tenant-solstice', 'Holiday Promo Plan', 'user-solstice-owner');

INSERT INTO public.chat_messages (id, tenant_id, thread_id, role, content, credits_charged)
VALUES
  ('msg-ns-rls', 'tenant-northstar', 'thread-ns-rls', 'user', 'Draft SLA update', 10),
  ('msg-sc-rls', 'tenant-solstice', 'thread-sc-rls', 'user', 'Draft Solstice holiday copy', 10);

INSERT INTO public.usage_ledger (id, tenant_id, actor_user_id, action, credits_delta, balance_after)
VALUES
  ('led-ns-rls', 'tenant-northstar', 'user-northstar-owner', 'chat_completion', -10, 4680),
  ('led-sc-rls', 'tenant-solstice', 'user-solstice-owner', 'chat_completion', -10, 20);

INSERT INTO public.billing_events (id, event_id, tenant_id, event_type, provider)
VALUES
  ('bill-ns', 'event-ns', 'tenant-northstar', 'fixture', 'demo_stripe'),
  ('bill-sc', 'event-sc', 'tenant-solstice', 'fixture', 'demo_stripe');

SET LOCAL ROLE rls_test_user;

DO $$
DECLARE
  actor RECORD;
  relation_name TEXT;
  scope_column TEXT;
  visible_rows INT;
  foreign_rows INT;
  affected INT;
BEGIN
  IF current_user <> 'rls_test_user' OR EXISTS (
    SELECT FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'Expected the restricted test role';
  END IF;

  FOR actor IN SELECT * FROM (VALUES
    ('user-northstar-owner', 'tenant-northstar', 'tenant-solstice', 'ns', 'sc'),
    ('user-solstice-owner', 'tenant-solstice', 'tenant-northstar', 'sc', 'ns')
  ) AS fixtures(user_id, own_id, other_id, own_key, other_key)
  LOOP
    PERFORM set_config('app.current_user_id', actor.user_id, true);
    IF public.current_actor_user_id() IS DISTINCT FROM actor.user_id
       OR NOT public.auth_is_tenant_owner(actor.own_id)
       OR public.auth_is_tenant_owner(actor.other_id) THEN
      RAISE EXCEPTION 'Unexpected owner context for %', actor.user_id;
    END IF;

    FOREACH relation_name IN ARRAY ARRAY[
      'tenants', 'memberships', 'memory_facts', 'chat_threads',
      'chat_messages', 'usage_ledger', 'billing_events'
    ] LOOP
      IF NOT row_security_active(format('public.%I', relation_name)::regclass) THEN
        RAISE EXCEPTION 'RLS inactive for %', relation_name;
      END IF;
      scope_column := CASE WHEN relation_name = 'tenants' THEN 'id' ELSE 'tenant_id' END;
      EXECUTE format(
        'SELECT count(*) FILTER (WHERE %1$I = $1), count(*) FILTER (WHERE %1$I <> $1)
           FROM public.%2$I', scope_column, relation_name
      ) INTO visible_rows, foreign_rows USING actor.own_id;
      IF visible_rows = 0 OR foreign_rows <> 0 THEN
        RAISE EXCEPTION 'Unexpected visibility for % on %: own %, foreign %',
          actor.user_id, relation_name, visible_rows, foreign_rows;
      END IF;
    END LOOP;

    -- Positive controls exercise the same grants and constraints as the denials.
    INSERT INTO public.memory_facts (id, tenant_id, category, content, created_by)
      VALUES ('control', actor.own_id, 'general', 'own', actor.user_id);
    UPDATE public.memory_facts SET content = 'updated' WHERE id = 'control';
    IF NOT FOUND THEN RAISE EXCEPTION 'Owner update failed'; END IF;
    -- Exercise UPDATE WITH CHECK on a visible source row, independently of SELECT.
    BEGIN
      UPDATE public.memory_facts SET tenant_id = actor.other_id WHERE id = 'control';
      RAISE EXCEPTION 'Expected RLS rejection of cross-tenant reassignment';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    DELETE FROM public.memory_facts WHERE id = 'control';
    IF NOT FOUND THEN RAISE EXCEPTION 'Owner delete failed'; END IF;

    INSERT INTO public.chat_messages (id, tenant_id, thread_id, role, content)
      VALUES ('own-msg-' || actor.own_key, actor.own_id,
              'thread-' || actor.own_key || '-rls', 'user', 'fixture');
    INSERT INTO public.usage_ledger (id, tenant_id, actor_user_id, action, credits_delta, balance_after)
      VALUES ('own-led-' || actor.own_key, actor.own_id, actor.user_id, 'chat_completion', -1, 1);
    INSERT INTO public.billing_events (id, event_id, tenant_id, event_type, provider)
      VALUES ('own-' || actor.own_key, 'own-' || actor.own_key, actor.own_id, 'fixture', 'demo_stripe');

    BEGIN
      INSERT INTO public.memory_facts (id, tenant_id, category, content, created_by)
        VALUES ('foreign-fact', actor.other_id, 'general', 'foreign', actor.user_id);
      RAISE EXCEPTION 'Foreign memory insert succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      INSERT INTO public.chat_messages (id, tenant_id, thread_id, role, content)
        VALUES ('foreign-msg', actor.other_id, 'thread-' || actor.other_key || '-rls', 'user', 'fixture');
      RAISE EXCEPTION 'Foreign message insert succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      INSERT INTO public.usage_ledger (id, tenant_id, actor_user_id, action, credits_delta, balance_after)
        VALUES ('foreign-led', actor.other_id, actor.user_id, 'chat_completion', -1, 1);
      RAISE EXCEPTION 'Foreign ledger insert succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      INSERT INTO public.billing_events (id, event_id, tenant_id, event_type, provider)
        VALUES ('foreign', 'foreign', actor.other_id, 'fixture', 'demo_stripe');
      RAISE EXCEPTION 'Foreign billing insert succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    UPDATE public.memory_facts SET content = 'foreign' WHERE tenant_id = actor.other_id;
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected <> 0 THEN RAISE EXCEPTION 'Foreign update succeeded'; END IF;
    DELETE FROM public.memory_facts WHERE tenant_id = actor.other_id;
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected <> 0 THEN RAISE EXCEPTION 'Foreign delete succeeded'; END IF;

    RAISE NOTICE 'Owner isolation checks passed for %', actor.user_id;
  END LOOP;
END $$;

SELECT set_config('app.current_user_id', 'user-northstar-member', true);
DO $$
BEGIN
  IF public.current_actor_user_id() IS DISTINCT FROM 'user-northstar-member'
     OR public.auth_is_tenant_owner('tenant-northstar')
     OR NOT EXISTS (SELECT FROM public.memory_facts WHERE id = 'fact-ns-rls') THEN
    RAISE EXCEPTION 'Missing member read access or incorrect member role';
  END IF;
  DELETE FROM public.memory_facts WHERE id = 'fact-ns-rls';
  IF FOUND THEN RAISE EXCEPTION 'Member deleted an owner-protected fact'; END IF;
  BEGIN
    INSERT INTO public.billing_events (id, event_id, tenant_id, event_type, provider)
      VALUES ('member', 'member', 'tenant-northstar', 'fixture', 'demo_stripe');
    RAISE EXCEPTION 'Member inserted a billing event';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'Member visibility and owner-only checks passed';
END $$;

ROLLBACK;
