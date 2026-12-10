-- Finance snapshot creation is service-only. The server resolves the target from
-- the caller's current authorised book and checks can_share_passport first.
create table public.finops_links (
 id uuid primary key default gen_random_uuid(),
 token text not null unique default (replace(gen_random_uuid()::text,'-','')||left(replace(gen_random_uuid()::text,'-',''),16)),
 user_id uuid not null references auth.users on delete cascade,
 workspace_id uuid references public.workspaces on delete cascade,
 section text not null check(section in ('subscriptions','bills','apps')),
 record text not null check(length(record) between 1 and 600),
 subscription uuid references public.home_items on delete cascade,
 invoice uuid references public.finops_entries on delete cascade,
 title text not null check(length(title)<=250),
 html text not null check(octet_length(html)<=1000000),
 created_at timestamptz not null default now(),
 days integer not null check(days in (1,7,30)),
 expires_at timestamptz not null,
 revoked boolean not null default false,
 views bigint not null default 0
);
create index on public.finops_links(user_id,workspace_id,section,record);
alter table public.finops_links enable row level security;
revoke all on public.finops_links from public,anon,authenticated;
grant select,insert,update on public.finops_links to service_role;
create function public.finops_reserve_share() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.workspace_id is not null and not exists(select from public.workspaces where id=new.workspace_id and owner_id=new.user_id)
 or new.subscription is not null and not exists(select from public.home_items where section='subscriptions' and id=new.subscription and user_id=new.user_id and workspace_id is not distinct from new.workspace_id)
 or new.invoice is not null and not exists(select from public.finops_entries where id=new.invoice and user_id=new.user_id and workspace_id is not distinct from new.workspace_id)
 or new.section='subscriptions' and new.subscription is null
 then raise exception 'Unavailable'; end if;
 perform public.reserve_operation(new.user_id,new.workspace_id,'share',1);
 new.expires_at:=now()+interval '24 hours'*new.days;
 return new;
end $$;
revoke all on function public.finops_reserve_share() from public,anon,authenticated;
create trigger finops_reserve_share before insert on public.finops_links for each row execute function public.finops_reserve_share();
CREATE OR REPLACE FUNCTION public.open_passport_share(_token text)
 RETURNS TABLE(title text, html text, expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF _token !~ '^[0-9a-f]{48}$' THEN RETURN; END IF;
  RETURN QUERY UPDATE public.passport_shares s SET views=s.views+1
    WHERE s.token=_token AND NOT s.revoked AND s.expires_at>now()
    AND EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=s.user_id AND NOT p.suspended)
    RETURNING s.title,s.html,s.expires_at;
  IF FOUND THEN RETURN; END IF;
  RETURN QUERY UPDATE public.finops_links s SET views=s.views+1
    WHERE s.token=_token AND NOT s.revoked AND s.expires_at>now()
    AND EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=s.user_id AND NOT p.suspended)
    AND (s.workspace_id IS NULL OR EXISTS(SELECT FROM public.workspaces w WHERE w.id=s.workspace_id AND w.owner_id=s.user_id))
    RETURNING s.title,s.html,s.expires_at;
END $function$;

