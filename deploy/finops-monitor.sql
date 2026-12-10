-- Staging only. Cron creates an expiring single-use token only when work is due.
create function public.finops_dispatch() returns bigint language plpgsql set search_path='' as $$
declare secret uuid;
begin
 delete from public.finops_ticks where expires < now();
 if not exists(select 1 from public.finops_jobs j
 join public.spend_connections c on c.id=j.connection
 join public.spend_qa_users a on a.user_id=c.user_id
 where j.recurring and j.due<=now() and c.status='connected'
 and public.feature_enabled(c.user_id,'finops_monitor') and public.feature_enabled(c.user_id,'finops_ledger')) then return null; end if;
 insert into public.finops_ticks default values returning nonce into secret;
 return net.http_post(url:='https://finops-review---matrixkeep-staging-web-msp44mt5hq-nw.a.run.app/api/internal/spend-events',headers:=jsonb_build_object('X-Finops-Tick',secret,'Content-Type','application/json'),body:='{}'::jsonb,timeout_milliseconds:=90000);
end $$;
revoke all on function public.finops_dispatch() from public,anon,authenticated,service_role;
select cron.schedule('matrixkeep-staging-finops','*/15 * * * *','select public.finops_dispatch()');
create or replace view public.finops_catalogue with(security_invoker=true) as
select c.*,coalesce(f.expanded,false) expanded,coalesce(f.absent,false) absent
from public.spend_catalogue c left join public.finops_registry f using(key)
where c.key !~* '(^|[-_.])(gmail|outlook|google-mail|microsoft-mail|google-drive|google-calendar|onedrive|one-drive)([-_.]|$)';
