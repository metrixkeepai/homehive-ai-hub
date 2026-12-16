-- The isolated caller can request one expiring tick and has no direct financial table access.
CREATE SCHEMA IF NOT EXISTS mk_worker;
REVOKE ALL ON SCHEMA mk_worker FROM PUBLIC, anon, authenticated;
CREATE FUNCTION mk_worker.next_finops_tick() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE token uuid;
BEGIN
 IF NOT pg_try_advisory_xact_lock(8102029) THEN RETURN NULL; END IF;
 DELETE FROM public.finops_ticks WHERE expires < now();
 IF EXISTS (SELECT FROM public.finops_ticks WHERE target IS NULL AND expires > now())
 OR NOT EXISTS (
   SELECT FROM public.finops_jobs j JOIN public.spend_connections c ON c.id=j.connection
   WHERE public.finops_workspace_rollout(c.user_id,c.workspace_id)
     AND j.recurring AND j.due<=now() AND c.status='connected'
     AND j.approved_remote=c.remote_id
     AND public.feature_enabled(c.user_id,'finops_monitor')
     AND public.feature_enabled(c.user_id,'finops_ledger')
 ) THEN RETURN NULL; END IF;
 INSERT INTO public.finops_ticks DEFAULT VALUES RETURNING nonce INTO token;
 RETURN token;
END $$;
REVOKE ALL ON FUNCTION mk_worker.next_finops_tick() FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA mk_worker TO mk_tick;
GRANT EXECUTE ON FUNCTION mk_worker.next_finops_tick() TO mk_tick;

CREATE TABLE mk_worker.daily_retention(day date PRIMARY KEY);
REVOKE ALL ON mk_worker.daily_retention FROM PUBLIC,anon,authenticated,service_role,mk_tick;
CREATE FUNCTION mk_worker.retain_once() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 INSERT INTO mk_worker.daily_retention VALUES (current_date) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM public.purge_expired_connector_data();
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION mk_worker.retain_once() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION mk_worker.retain_once() TO mk_tick;
