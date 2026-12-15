-- Use once as the dedicated auth schema owner after GoTrue schema setup.
-- Existing helpers intentionally cause a duplicate error. Review them instead of overwriting.
-- PostgREST verifies the token before setting transaction-local request.jwt.claims.
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE SECURITY INVOKER
SET search_path='' AS $$
 SELECT nullif(coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb ->> 'sub',
                        current_setting('request.jwt.claim.sub',true)),'')::uuid
$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE SECURITY INVOKER
SET search_path='' AS $$
 SELECT nullif(coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb ->> 'role',
                        current_setting('request.jwt.claim.role',true)),'')
$$;
REVOKE EXECUTE ON FUNCTION auth.uid(),auth.role() FROM PUBLIC;
GRANT USAGE ON SCHEMA auth TO anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION auth.uid(),auth.role() TO anon,authenticated,service_role;
