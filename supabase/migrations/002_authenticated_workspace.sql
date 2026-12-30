-- Requires 001 and PostgREST roles anon, authenticated and service_role.
-- Apply as the schema administrator in a dedicated workspace database.
BEGIN;

-- Only the gateway's verified JWT supplies identity. The 001 policy fixture's
-- app.current_user_id simulation deliberately has no effect in this deployment.
CREATE OR REPLACE FUNCTION public.current_actor_user_id() RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN claims->>'role' = 'authenticated'
    AND NULLIF(claims->>'session_id','') IS NOT NULL
    AND COALESCE(claims->>'is_anonymous','false') = 'false'
    THEN NULLIF(claims->>'sub', '') END
  FROM (SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb AS claims) jwt
$$;

REVOKE ALL ON public.tenants, public.memberships, public.memory_facts, public.chat_threads,
  public.chat_messages, public.usage_ledger, public.billing_events FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.current_actor_user_id(), public.auth_tenant_ids(),
  public.auth_is_tenant_owner(text) FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA public TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_actor_user_id(), public.auth_tenant_ids(),
  public.auth_is_tenant_owner(text) TO authenticated;
GRANT SELECT (tenant_id, user_id, role) ON public.memberships TO authenticated;
CREATE POLICY memberships_self_only ON public.memberships AS RESTRICTIVE FOR SELECT TO authenticated
  USING (user_id = public.current_actor_user_id());
GRANT SELECT ON public.tenants, public.memory_facts, public.chat_threads, public.chat_messages,
  public.usage_ledger, public.billing_events TO authenticated;
GRANT INSERT, DELETE ON public.memory_facts TO authenticated;
GRANT INSERT ON public.chat_threads TO authenticated;
CREATE POLICY manual_fact_actor ON public.memory_facts AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (created_by = public.current_actor_user_id() AND source = 'manual');
CREATE POLICY thread_actor ON public.chat_threads AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (created_by = public.current_actor_user_id());

-- Only the application should submit model replies. Provision a digest out of band.
CREATE SCHEMA workspace_private;
REVOKE ALL ON SCHEMA workspace_private FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE workspace_private.chat_writer (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  digest bytea NOT NULL
);
REVOKE ALL ON workspace_private.chat_writer FROM PUBLIC, anon, authenticated, service_role;

-- One RPC transaction, with the credit price fixed server-side. Recheck and lock
-- membership after inference, then serialize concurrent charges on the tenant.
CREATE FUNCTION public.workspace_chat(p_tenant text, p_input jsonb, p_writer text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor text := public.current_actor_user_id();
  thread text := p_input->>'threadId';
  cost constant integer := 10;
  org public.tenants;
  item jsonb;
  fact public.memory_facts;
  facts jsonb := '[]';
  extracted text[] := '{}';
  applied text[] := ARRAY(SELECT jsonb_array_elements_text(p_input->'appliedMemoryIds'));
  user_msg text := gen_random_uuid()::text;
  assistant_msg text := gen_random_uuid()::text;
  ledger_id text := gen_random_uuid()::text;
  sent timestamptz := clock_timestamp();
  replied timestamptz := sent + interval '1 millisecond';
  meta jsonb := jsonb_build_object('threadId',thread,'provider',p_input->>'provider');
BEGIN
  IF NOT EXISTS (
    SELECT FROM workspace_private.chat_writer
      WHERE digest = sha256(convert_to(p_writer, 'UTF8'))
  ) THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM public.memberships WHERE tenant_id = p_tenant AND user_id = actor FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM public.chat_threads WHERE tenant_id = p_tenant AND id = thread FOR KEY SHARE;
  IF NOT FOUND OR EXISTS (
    SELECT FROM unnest(applied) AS a(id) WHERE NOT EXISTS (
      SELECT FROM public.memory_facts f WHERE f.tenant_id = p_tenant AND f.id = a.id
    )
  ) THEN RAISE insufficient_privilege; END IF;

  UPDATE public.tenants SET credits_used = credits_used + cost, updated_at = now()
    WHERE id = p_tenant AND credit_limit - credits_used >= cost RETURNING * INTO org;
  IF NOT FOUND THEN RAISE SQLSTATE 'PT402' USING MESSAGE = 'Quota exceeded'; END IF;
  FOR item IN SELECT jsonb_array_elements(p_input->'extractedMemories') LOOP
    INSERT INTO public.memory_facts(id, tenant_id, category, content, source, created_by)
      VALUES(gen_random_uuid(), p_tenant, item->>'category', item->>'content', 'chat_extracted', actor)
      RETURNING * INTO fact;
    extracted := array_append(extracted, fact.id);
    facts := facts || jsonb_build_object('id', fact.id, 'tenantId', p_tenant, 'category', fact.category,
      'content', fact.content, 'source', fact.source, 'createdBy', actor,
      'createdAt', fact.created_at, 'updatedAt', fact.updated_at);
  END LOOP;
  INSERT INTO public.chat_messages(id, tenant_id, thread_id, role, content, provider,
    applied_memory_ids, extracted_memory_ids, credits_charged, created_at) VALUES
    (user_msg, p_tenant, thread, 'user', p_input->>'userPrompt', NULL, '{}', '{}', 0, sent),
    (assistant_msg, p_tenant, thread, 'assistant', p_input->>'assistantReply',
      p_input->>'provider', applied, extracted, cost, replied);
  INSERT INTO public.usage_ledger(id, tenant_id, actor_user_id, action, credits_delta,
    balance_after, metadata, created_at)
    VALUES(ledger_id, p_tenant, actor, 'chat_completion', -cost,
      org.credit_limit - org.credits_used, meta, replied);
  RETURN jsonb_build_object('tenant',to_jsonb(org),'extractedFacts',facts,
    'userMessage',jsonb_build_object('id',user_msg,'tenantId',p_tenant,'threadId',thread,
      'role','user','content',p_input->>'userPrompt','provider',NULL,'appliedMemoryIds','[]'::jsonb,
      'extractedMemoryIds','[]'::jsonb,'creditsCharged',0,'createdAt',sent),
    'assistantMessage',jsonb_build_object('id',assistant_msg,'tenantId',p_tenant,'threadId',thread,
      'role','assistant','content',p_input->>'assistantReply','provider',p_input->>'provider',
      'appliedMemoryIds',applied,'extractedMemoryIds',extracted,'creditsCharged',cost,'createdAt',replied),
    'ledgerEntry',jsonb_build_object('id',ledger_id,'tenantId',p_tenant,'actorUserId',actor,
      'action','chat_completion','creditsDelta',-cost,'balanceAfter',org.credit_limit-org.credits_used,
      'metadata',meta,'createdAt',replied));
END $$;
REVOKE ALL ON FUNCTION public.workspace_chat(text,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.workspace_chat(text,jsonb,text) TO authenticated;

-- Only the signed webhook adapter can record upgrades. The unique event ID
-- arbitrates concurrent deliveries before any credits are granted.
CREATE FUNCTION public.workspace_upgrade(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  org public.tenants;
  evt public.billing_events;
  outcome text := 'duplicate_ignored';
BEGIN
  SELECT * INTO STRICT org FROM public.tenants WHERE id = p_input->>'tenantId' FOR UPDATE;
  INSERT INTO public.billing_events(id,event_id,tenant_id,event_type,provider,amount_cents,
    credits_granted,signature_verified,payload)
    VALUES(gen_random_uuid(),p_input->>'eventId',org.id,'checkout.session.completed',
      'stripe',4900,5000,true,p_input->'payload')
    ON CONFLICT (event_id) DO NOTHING RETURNING * INTO evt;
  IF FOUND THEN
    outcome := 'upgraded';
    UPDATE public.tenants SET plan='pro',credit_limit=5000,
      stripe_subscription_id=p_input->>'subscriptionId',updated_at=now()
      WHERE id=org.id RETURNING * INTO org;
    INSERT INTO public.usage_ledger(id,tenant_id,actor_user_id,action,credits_delta,balance_after,metadata)
      VALUES(gen_random_uuid(),org.id,'stripe-webhook','plan_upgrade_grant',5000,
        greatest(0,5000-org.credits_used),jsonb_build_object('eventId',evt.event_id));
  ELSE
    SELECT * INTO STRICT evt FROM public.billing_events
      WHERE event_id=p_input->>'eventId' AND tenant_id=org.id;
  END IF;
  RETURN jsonb_build_object('status',outcome,'tenant',to_jsonb(org),'event',
    jsonb_build_object('id',evt.id,'eventId',evt.event_id,'tenantId',evt.tenant_id,
      'eventType',evt.event_type,'provider',evt.provider,'amountCents',evt.amount_cents,
      'creditsGranted',evt.credits_granted,'signatureVerified',evt.signature_verified,
      'payload',evt.payload,'processedAt',evt.processed_at));
END $$;
REVOKE ALL ON FUNCTION public.workspace_upgrade(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.workspace_upgrade(jsonb) TO service_role;
COMMIT;
