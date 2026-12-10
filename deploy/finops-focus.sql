begin;
-- Worker-private storage. Only published rows enter financial dashboards.
create table if not exists public.finops_focus_stage (
 connection uuid not null references public.finops_jobs(connection) on delete cascade,
 ticket uuid not null, ref text not null, item jsonb not null,
 primary key (connection,ticket,ref)
);
create table if not exists public.finops_focus_periods (
 connection uuid not null references public.finops_jobs(connection) on delete cascade,
 partition text not null, snapshot text not null, row_count bigint not null,
 completed timestamptz not null default now(), primary key(connection,partition)
);
alter table public.finops_rows add column if not exists focus_connection uuid;
alter table public.finops_rows add column if not exists focus_partition text;
create index if not exists finops_focus_active_period on public.finops_rows(focus_connection,focus_partition) where retired is null and focus_connection is not null;
alter table public.finops_focus_stage enable row level security;
alter table public.finops_focus_periods enable row level security;
revoke all on public.finops_focus_stage,public.finops_focus_periods from public,anon,authenticated;
grant select,insert,update,delete on public.finops_focus_stage,public.finops_focus_periods to service_role;

create or replace function public.finops_focus_publish(job uuid, ticket_id uuid, period_key text, fingerprint text, expected_count bigint)
returns void language plpgsql set search_path='' as $fn$
declare c public.spend_connections; n bigint;
begin
 select sc.* into strict c from public.spend_connections sc join public.finops_jobs j on j.connection=sc.id
 where sc.id=job and j.lease=ticket_id and sc.status='connected' and sc.provider='aws-sigv4'
 and sc.user_id=sc.account_id and sc.remote_id=j.approved_remote for update of j,sc;
 if not public.finops_workspace_rollout(c.user_id,c.workspace_id)
 or not public.feature_enabled(c.user_id,'finops_ledger') or not public.feature_enabled(c.user_id,'finops_cloud')
 or (c.workspace_id is not null and not exists(select from public.workspaces where id=c.workspace_id and owner_id=c.user_id))
 or period_key !~ '^BILLING_PERIOD=[0-9]{4}-(0[1-9]|1[0-2])$' or fingerprint !~ '^[0-9a-f]{64}$' then raise exception 'unavailable'; end if;
 perform pg_advisory_xact_lock(hashtextextended('finops:'||c.user_id::text,0));
 select count(*) into n from public.finops_focus_stage where connection=job and ticket=ticket_id;
 if n<>expected_count then raise exception 'Incomplete AWS delivery'; end if;
 -- AWS FOCUS 1.2 supplies no immutable line ID. Rebuild each partition's
 -- dimensional totals using numeric arithmetic, independent of file order or chunk sizes.
 create temporary table mk_focus_totals on commit drop as
 with dimensions as (
  select item-array['ref','amount','quantity'] as dims, item from public.finops_focus_stage
  where connection=job and ticket=ticket_id
 ), grouped as (
  select dims,sum((item->>'amount')::numeric) amount,sum((item->>'quantity')::numeric) quantity
  from dimensions group by dims
 ), identified as (
  select *, 'aws-focus:'||encode(sha256(convert_to(jsonb_build_array(job,period_key,dims)::text,'UTF8')),'hex') ref from grouped
 )
 select ref,dims||jsonb_strip_nulls(jsonb_build_object('ref',ref,'amount',amount::text,'quantity',quantity::text)) item from identified;
 create unique index on mk_focus_totals(ref);
 update public.finops_rows r set retired=now() where r.focus_connection=job and r.focus_partition=period_key and r.retired is null
 and not exists(select from pg_temp.mk_focus_totals s where s.ref=r.item->>'ref' and s.item=r.item);
 insert into public.finops_rows(user_id,workspace_id,provider,source,item,focus_connection,focus_partition)
 select c.user_id,c.workspace_id,c.provider,'FOCUS',s.item,job,period_key from pg_temp.mk_focus_totals s
 where not exists(select from public.finops_rows r where
 r.focus_connection=job and r.focus_partition=period_key and r.retired is null and r.item->>'ref'=s.ref);
 insert into public.finops_focus_periods(connection,partition,snapshot,row_count) values(job,period_key,fingerprint,n)
 on conflict(connection,partition) do update set snapshot=excluded.snapshot,row_count=excluded.row_count,completed=now();
 delete from public.finops_focus_stage where connection=job and ticket=ticket_id;
end $fn$;
revoke all on function public.finops_focus_publish(uuid,uuid,text,text,bigint) from public,anon,authenticated;
grant execute on function public.finops_focus_publish(uuid,uuid,text,text,bigint) to service_role;
commit;
