-- Staging-only. Applied separately from Drizzle's protected migration sequence.
insert into public.feature_flags(key,name,description,enabled,rollout)
select 'finops_'||k,'FinOps · '||k,'Spend QA allowlist only',true,100
from unnest(array['catalogue','ledger','cloud','ai','monitor']) k on conflict do nothing;

create table public.finops_registry(
 key text primary key, reviewed_at timestamptz not null default now(), metadata jsonb not null,
 expanded boolean not null default false, absent boolean not null default false
);
create table public.finops_rows(
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users on delete cascade,
 workspace_id uuid references public.workspaces on delete cascade,
 provider text not null references public.spend_providers(key),
 source text not null check(source in ('Manual','FOCUS','Provider')),
 posted timestamptz not null default now(), retired timestamptz,
 item jsonb not null check(jsonb_typeof(item)='object' and item ?& array['ref','day','kind','amount','currency'])
);
create unique index finops_active on public.finops_rows
(user_id,workspace_id,provider,(item->>'kind'),(item->>'ref')) nulls not distinct where retired is null;
create index finops_audit on public.finops_rows(user_id,workspace_id,provider,posted desc);
create table public.finops_jobs(
 connection uuid primary key references public.spend_connections(id) on delete cascade,
 consented timestamptz not null default now(), due timestamptz not null default now(),
 lease uuid, failures int not null default 0, success timestamptz, attempted timestamptz,
 stats jsonb not null default '{}'
);
create index finops_due on public.finops_jobs(due);
create table public.finops_ticks(
 nonce uuid primary key default gen_random_uuid(), expires timestamptz not null default now()+interval '3 minutes'
);
create view public.finops_catalogue with(security_invoker=true) as
select c.*,coalesce(f.expanded,false) expanded,coalesce(f.absent,false) absent
from public.spend_catalogue c left join public.finops_registry f using(key)
where c.key !~* '(^|[-_.])(gmail|outlook|google-mail|microsoft-mail)([-_.]|$)';

create function public.finops_post(u uuid,w uuid,p text,s text,items jsonb,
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
 if s='Provider' then
  perform 1 from public.spend_connections c join public.finops_jobs j on j.connection=c.id
  where j.connection=job and j.lease=ticket and c.status='connected' and c.user_id=u
  and c.workspace_id is not distinct from w and c.provider=p for update;
  if not found then raise exception 'stale consent';end if;
 end if;
 for v in select value from jsonb_array_elements(items) loop
  select * into old from public.finops_rows where user_id=u and workspace_id is not distinct from w
   and provider=p and item->>'ref'=v->>'ref' and item->>'kind'=v->>'kind' and retired is null for update;
  if found then
   if old.item=v and old.source=s then continue; end if;
   if s<>'Provider' or old.source<>s then raise exception 'conflicting evidence';end if;
   update public.finops_rows set retired=now() where id=old.id;
  end if;
  insert into public.finops_rows(user_id,workspace_id,provider,source,item) values (u,w,p,s,v);
  n:=n+1;
 end loop;
 if (select count(*) from public.finops_rows where user_id=u and workspace_id is not distinct from w and retired is null)>5000
 then raise exception 'preview capacity'; end if;
 if job is not null then
  update public.finops_jobs set lease=null,success=now(),failures=0,stats=metrics,
    due=now()+case when p in ('github','xero') then interval '7 days' else interval '1 day' end
   where connection=job and lease=ticket;
  insert into public.spend_connection_events(user_id,workspace_id,provider,action,event_key)
   values(u,w,p,'Financial sync completed',ticket::text);
 end if;
 return n;
end $$;
create function public.finops_snapshot(u uuid,w uuid,p text) returns jsonb
language sql stable set search_path='' as $$
select coalesce(jsonb_agg(jsonb_build_object('provider',provider,'item',item,'source',source,'id',id,'posted',posted)
order by item->>'day' desc,id),'[]'::jsonb)
from public.finops_rows where user_id=u and workspace_id is not distinct from w and retired is null
and (p is null or provider=p)
$$;

alter table public.finops_registry enable row level security;
alter table public.finops_rows enable row level security;
alter table public.finops_jobs enable row level security;
alter table public.finops_ticks enable row level security;
revoke all on public.finops_registry,public.finops_rows,public.finops_jobs,public.finops_ticks,public.finops_catalogue from public,anon,authenticated;
grant select,insert,update,delete on public.finops_registry,public.finops_rows,public.finops_jobs,public.finops_ticks to service_role;
grant select on public.finops_catalogue to service_role;
revoke all on function public.finops_post, public.finops_snapshot from public,anon,authenticated;
grant execute on function public.finops_post, public.finops_snapshot to service_role;
