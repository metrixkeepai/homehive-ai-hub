alter table public.finops_jobs add column locator text not null default '';
create or replace function public.finops_post(u uuid,w uuid,p text,s text,items jsonb,
 job uuid default null, ticket uuid default null, metrics jsonb default '{}')
returns int language plpgsql set search_path='' as $$
declare v jsonb; old public.finops_rows; n int:=0;
begin
 perform pg_advisory_xact_lock(hashtextextended('finops:'||u::text,0));
 if not exists(select 1 from public.spend_qa_users where user_id=u)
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
end $$;


create unique index finops_export_identity on public.finops_rows
(user_id,workspace_id,(case when provider in ('aws','aws-sigv4') then 'aws'
 when provider in ('mk-azure-billing','azure-blob-storage') then 'azure'
 else 'google' end),(item->>'ref')) nulls not distinct
where retired is null and source='FOCUS' and provider in
('aws','aws-sigv4','mk-azure-billing','azure-blob-storage','mk-google-cloud-billing','google-cloud-storage');
