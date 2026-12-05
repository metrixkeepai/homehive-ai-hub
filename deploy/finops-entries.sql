create table public.finops_entries (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users on delete cascade,
 workspace_id uuid references public.workspaces on delete cascade,
 posted timestamptz not null default now(),
 identity_key text not null,
 bill uuid references public.finops_entries(id),
 item jsonb not null,
 unique nulls not distinct(user_id, workspace_id, identity_key)
);
create index on public.finops_entries(bill);
alter table public.finops_entries enable row level security;
revoke all on public.finops_entries from public,anon,authenticated;
grant select,insert on public.finops_entries to service_role;
create function public.finops_check_payment() returns trigger language plpgsql set search_path='' as $$
declare i jsonb; paid numeric; refunded numeric;
begin
 if new.bill is null then return new; end if;
 select item into strict i from public.finops_entries where id=new.bill and user_id=new.user_id and workspace_id is not distinct from new.workspace_id and item->>'kind'='Outstanding' for update;
 if new.item->>'currency' <> i->>'currency' then raise exception 'Currency mismatch'; end if;
 select coalesce(sum((item->>'amount')::numeric) filter(where item->>'kind'='Payment'),0),
 coalesce(sum((item->>'amount')::numeric) filter(where item->>'kind'='Refund'),0)
 into paid,refunded from public.finops_entries where bill=new.bill;
 if (new.item->>'kind'='Payment' and paid+(new.item->>'amount')::numeric>(i->>'amount')::numeric)
 or (new.item->>'kind'='Refund' and refunded+(new.item->>'amount')::numeric>paid) then raise exception 'Exceeds balance'; end if;
 return new;
end $$;
revoke all on function public.finops_check_payment() from public,anon,authenticated;
create trigger finops_check_payment before insert on public.finops_entries for each row execute function public.finops_check_payment();
