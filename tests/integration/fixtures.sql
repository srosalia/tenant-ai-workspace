-- Disposable PostgreSQL CI service only. Create a gateway login with no table grants.
CREATE ROLE test_gateway LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS PASSWORD :'gateway_password';
GRANT authenticated, anon, service_role TO test_gateway;
INSERT INTO workspace_private.chat_writer(digest) VALUES(sha256(convert_to(:'writer', 'UTF8')));

INSERT INTO public.tenants(id, slug, name, industry, credit_limit) VALUES
  ('a','alpha','Alpha','synthetic',20), ('b','beta','Beta','synthetic',50);
INSERT INTO public.memberships(id,tenant_id,user_id,email,role) VALUES
  ('1','a','alice','alice@example.invalid','owner'),
  ('2','b','bob','bob@example.invalid','owner'),
  ('3','a','member','member@example.invalid','member'),
  ('4','a','dual','dual@example.invalid','member'),
  ('5','b','dual','dual@example.invalid','owner');
INSERT INTO public.memory_facts(id,tenant_id,category,content,created_by) VALUES
  ('fact-a','a','general','Alpha only','alice'), ('fact-b','b','general','Beta only','bob');
INSERT INTO public.chat_threads(id,tenant_id,title,created_by) VALUES
  ('thread-a','a','Alpha thread','alice'), ('thread-b','b','Beta thread','bob');
