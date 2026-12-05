alter table public.finops_jobs add column recurring boolean not null default false,
 add column error text, add column approved_remote text;
alter table public.finops_ticks add column target uuid;
-- Any successful reconnection requires fresh financial consent.
create function public.finops_revoke() returns trigger language plpgsql set search_path='' as $$
begin
 delete from public.finops_jobs where connection=old.id;
 return new;
end $$;
revoke all on function public.finops_revoke from public,anon,authenticated;
create trigger finops_revoke after update of remote_id on public.spend_connections
 for each row execute function public.finops_revoke();
