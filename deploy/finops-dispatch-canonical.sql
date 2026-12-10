CREATE OR REPLACE FUNCTION public.finops_dispatch()
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare secret uuid;
begin
 delete from public.finops_ticks where expires < now();
 if not exists(select 1 from public.finops_jobs j
 join public.spend_connections c on c.id=j.connection
 
 where public.finops_workspace_rollout(c.user_id,c.workspace_id) and j.recurring and j.due<=now() and c.status='connected'
 and public.feature_enabled(c.user_id,'finops_monitor') and public.feature_enabled(c.user_id,'finops_ledger')) then return null; end if;
 insert into public.finops_ticks default values returning nonce into secret;
 return net.http_post(url:='https://matrixkeep-staging-web-893477687403.europe-west2.run.app/api/internal/spend-events',headers:=jsonb_build_object('X-Finops-Tick',secret,'Content-Type','application/json'),body:='{}'::jsonb,timeout_milliseconds:=90000);
end $function$
;
