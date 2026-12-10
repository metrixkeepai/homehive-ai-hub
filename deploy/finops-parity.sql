CREATE FUNCTION public.finops_workspace_rollout(account uuid, workspace uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path='' AS $$
declare h bigint:=0; c text; f public.feature_flags;
begin
 if not exists(select from public.profiles where id=account and not suspended) or (workspace is not null and not exists(select from public.workspaces where id=workspace and owner_id=account)) then return false; end if;
 if exists(select from public.spend_qa_users where user_id=account) then return true; end if;
 if workspace is null then return public.feature_enabled(account,'subscription_intelligence');end if;
 select * into f from public.feature_flags where key='subscription_intelligence';
 if not found or not f.enabled then return false;end if;
 if cardinality(f.audiences)>0 and not exists(select from public.workspaces where id=workspace and type=any(f.audiences)) then return false;end if;
 foreach c in array regexp_split_to_array(account::text,'') loop h:=mod(h*31+ascii(c),4294967296);end loop;
 return mod(h,100)<f.rollout;
end $$;
revoke all on function public.finops_workspace_rollout(uuid,uuid) from public,anon,authenticated;
grant execute on function public.finops_workspace_rollout(uuid,uuid) to service_role;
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
 return net.http_post(url:='https://finops-review---matrixkeep-staging-web-msp44mt5hq-nw.a.run.app/api/internal/spend-events',headers:=jsonb_build_object('X-Finops-Tick',secret,'Content-Type','application/json'),body:='{}'::jsonb,timeout_milliseconds:=90000);
end $function$
;
CREATE OR REPLACE FUNCTION public.finops_post(u uuid, w uuid, p text, s text, items jsonb, job uuid DEFAULT NULL::uuid, ticket uuid DEFAULT NULL::uuid, metrics jsonb DEFAULT '{}'::jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v jsonb; old public.finops_rows; n int:=0;
begin
 perform pg_advisory_xact_lock(hashtextextended('finops:'||u::text,0));
 if not public.finops_workspace_rollout(u,w)
 or not public.feature_enabled(u,'finops_ledger')
 or (w is not null and not exists(select 1 from public.workspaces where id=w and owner_id=u))
 or not exists(select 1 from public.finops_catalogue where key=p and visible)
 or jsonb_array_length(items)>500 then raise exception 'unavailable'; end if;
 if s='Provider' or job is not null then
  perform 1 from public.spend_connections c join public.finops_jobs j on j.connection=c.id
  where j.connection=job and j.lease=ticket and c.remote_id=j.approved_remote and c.status='connected' and c.user_id=u
  and c.workspace_id is not distinct from w and c.provider=p for update;
  if not found then raise exception 'stale consent';end if;
 end if;
 for v in select value from jsonb_array_elements(items) loop
  select * into old from public.finops_rows where user_id=u and workspace_id is not distinct from w
   and provider=p and item->>'ref'=v->>'ref' and item->>'kind'=v->>'kind' and retired is null for update;
  if found then
   if old.item=v and old.source=s then continue; end if;
   if job is null or old.source<>s then raise exception 'conflicting evidence';end if;
   update public.finops_rows set retired=now() where id=old.id;
  end if;
  insert into public.finops_rows(user_id,workspace_id,provider,source,item) values (u,w,p,s,v);
  n:=n+1;
 end loop;
 if (select count(*) from public.finops_rows where user_id=u and workspace_id is not distinct from w and retired is null)>5000
 then raise exception 'preview capacity'; end if;
 if job is not null then
  update public.finops_jobs set lease=null,success=now(),failures=0,stats=metrics,
    due=now()+case when p in ('github','github-pat','xero') then interval '7 days' else interval '1 day' end
   where connection=job and lease=ticket;
  insert into public.spend_connection_events(user_id,workspace_id,provider,action,event_key)
   values(u,w,p,'Financial sync completed',ticket::text);
 end if;
 return n;
end $function$
;
