-- A null workspace denotes the account owner's personal household, never a global scope.
-- Legacy family/team contacts remain contacts. They are not evidence of consent.
create table public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  email text not null check (email=lower(trim(email)) and length(email) between 3 and 254),
  display_name text not null check(length(trim(display_name)) between 1 and 120),
  role text not null check(role in ('member','admin')),
  state text not null check(state in ('invited','active','inactive','removed')),
  assignment_id uuid references public.home_items(id) on delete restrict,
  invited_by uuid references auth.users(id) on delete set null,
  invited_at timestamptz not null default now(),
  joined_at timestamptz,
  unique nulls not distinct(owner_id,workspace_id,email)
);
create index workspace_members_principal on public.workspace_members(user_id,owner_id,workspace_id) where state='active';
create table public.workspace_invitations (
  member_id uuid primary key references public.workspace_members(id) on delete cascade,
  token_hash text unique not null check(token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  dispatch_id uuid not null unique default gen_random_uuid(),
  delivery_state text not null default 'queued' check(delivery_state in ('queued','claimed','sent','uncertain'))
);
create table public.workspace_membership_audit (
  id bigint generated always as identity primary key,
  member_id uuid not null references public.workspace_members(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  event text not null, at timestamptz not null default now()
);
alter table public.workspace_members enable row level security;
alter table public.workspace_invitations enable row level security;
alter table public.workspace_membership_audit enable row level security;
revoke all on public.workspace_members, public.workspace_invitations, public.workspace_membership_audit from public, anon, authenticated;
grant select on public.workspace_members to authenticated;
create policy membership_directory on public.workspace_members for select to authenticated using(owner_id=auth.uid() or user_id=auth.uid());
grant all on public.workspace_members, public.workspace_invitations, public.workspace_membership_audit to service_role;

-- The backend supplies the authenticated actor. No client can execute these RPCs.
create function public.member_seats(_owner uuid) returns bigint language sql stable security invoker set search_path=public,pg_temp as $$
  select 1 + count(distinct m.email) from workspace_members m left join workspace_invitations i on i.member_id=m.id
  where m.owner_id=_owner and (m.state='active' or (m.state='invited' and i.expires_at>now()))
$$;
create function public.issue_member_invitation(_actor uuid,_owner uuid,_workspace uuid,_email text,_name text,_role text,_assignment uuid,_hash text)
returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare m workspace_members; cfg jsonb; recipient text := lower(trim(_email)); is_resend boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(_owner::text,1));
  if _workspace is not null and not exists(select from workspaces where id=_workspace and owner_id=_owner) then raise exception 'Workspace unavailable'; end if;
  if not exists(select from profiles where id=_actor and not suspended) or not exists(select from profiles where id=_owner and not suspended) or (_actor<>_owner and not exists(select from workspace_members where owner_id=_owner and workspace_id is not distinct from _workspace and user_id=_actor and state='active' and role='admin' and (assignment_id is null or assignment_id=_assignment))) then raise exception 'Administrator required'; end if;
  if exists(select from auth.users where id=_owner and lower(email)=recipient) then raise exception 'Owner already occupies a seat'; end if;
  if _assignment is not null and not exists(select from home_items where id=_assignment and user_id=_owner and workspace_id is not distinct from _workspace and section in ('my-home','locations')) then raise exception 'Assignment unavailable'; end if;
  select * into m from workspace_members where owner_id=_owner and workspace_id is not distinct from _workspace and email=recipient for update;
  if m.id is not null and _actor<>_owner and not exists(select from workspace_members a where a.user_id=_actor and a.owner_id=_owner and a.workspace_id is not distinct from _workspace and a.state='active' and a.role='admin' and (a.assignment_id is null or a.assignment_id=m.assignment_id)) then raise exception 'Administrator required'; end if;
  is_resend := m.state='invited';
  if m.state in ('active','inactive') then raise exception 'Membership already exists'; end if;
  cfg:=account_entitlements(_owner)->'users';
  if not coalesce((cfg->>'on')::boolean,false) then raise exception 'Member allowance unavailable'; end if;
  if not exists(select from workspace_members x left join workspace_invitations i on i.member_id=x.id where x.owner_id=_owner and x.email=recipient and (x.state='active' or (x.state='invited' and i.expires_at>now())))
    and member_seats(_owner)>=(cfg->>'limit')::bigint then raise exception 'Member allowance reached'; end if;
  insert into workspace_members(owner_id,workspace_id,email,display_name,role,state,assignment_id,invited_by)
   values(_owner,_workspace,recipient,_name,_role,'invited',_assignment,_actor)
   on conflict(owner_id,workspace_id,email) do update set display_name=excluded.display_name,role=excluded.role,state='invited',user_id=null,joined_at=null,assignment_id=excluded.assignment_id,invited_by=_actor,invited_at=now() returning * into m;
  insert into workspace_invitations(member_id,token_hash,expires_at) values(m.id,_hash,now()+interval '7 days')
    on conflict(member_id) do update set token_hash=excluded.token_hash,expires_at=excluded.expires_at,dispatch_id=gen_random_uuid(),delivery_state='queued';
  insert into workspace_membership_audit(member_id,actor_id,event) values(m.id,_actor,case when is_resend then 'resent' else 'invited' end);
  return m.id;
end $$;
create function public.accept_member_invitation(_actor uuid,_hash text) returns uuid
language plpgsql security invoker set search_path=public,pg_temp as $$
declare m workspace_members; account uuid; cfg jsonb; active_seats bigint;
begin
  select x.owner_id into account from workspace_members x join workspace_invitations i on i.member_id=x.id where i.token_hash=_hash;
  if account is null then raise exception 'Invitation unavailable'; end if;
  perform pg_advisory_xact_lock(hashtextextended(account::text,1));
  select x.* into m from workspace_members x join workspace_invitations i on i.member_id=x.id
   join auth.users u on u.id=_actor and lower(u.email)=x.email and u.email_confirmed_at is not null
   where i.token_hash=_hash and i.expires_at>now() and x.state='invited' for update of x;
  if m.id is null then raise exception 'Invitation unavailable'; end if;
  if not exists(select from profiles where id=_actor and not suspended) or not exists(select from profiles where id=account and not suspended) then raise exception 'Account unavailable'; end if;
  cfg:=account_entitlements(account)->'users';
  select 1+count(distinct email) into active_seats from workspace_members where owner_id=account and state='active' and user_id is distinct from _actor;
  if not coalesce((cfg->>'on')::boolean,false) or active_seats>=(cfg->>'limit')::bigint then raise exception 'Member allowance reached'; end if;
  delete from workspace_invitations where member_id=m.id;
  update workspace_members set state='active',user_id=_actor,joined_at=now() where id=m.id;
  insert into workspace_membership_audit(member_id,actor_id,event) values(m.id,_actor,'accepted');
  return m.id;
end $$;
revoke all on function public.member_seats(uuid),public.issue_member_invitation(uuid,uuid,uuid,text,text,text,uuid,text),public.accept_member_invitation(uuid,text) from public,anon,authenticated;
grant execute on function public.member_seats(uuid),public.issue_member_invitation(uuid,uuid,uuid,text,text,text,uuid,text),public.accept_member_invitation(uuid,text) to service_role;

create function public.manage_workspace_member(_actor uuid,_id uuid,_action text,_name text default null,_role text default null)
returns void language plpgsql security invoker set search_path=public,pg_temp as $$
declare m workspace_members; account uuid; cfg jsonb;
begin
  select owner_id into account from workspace_members where id=_id;
  if account is null then raise exception 'Membership unavailable'; end if;
  perform pg_advisory_xact_lock(hashtextextended(account::text,1));
  select * into strict m from workspace_members where id=_id for update;
  if not exists(select from profiles where id=_actor and not suspended) or not exists(select from profiles where id=account and not suspended) or (_actor<>m.owner_id and not exists(select from workspace_members where owner_id=account and workspace_id is not distinct from m.workspace_id and user_id=_actor and role='admin' and state='active' and (assignment_id is null or assignment_id=m.assignment_id))) then raise exception 'Administrator required'; end if;
  if m.state='removed' then raise exception 'Membership removed'; end if;
  if _action='edit' then
    update workspace_members set display_name=coalesce(_name,display_name),role=coalesce(_role,role) where id=_id;
  elsif _action='deactivate' and m.state='active' then
    update workspace_members set state='inactive' where id=_id;
  elsif _action='reactivate' and m.state='inactive' and m.user_id is not null then
    cfg:=account_entitlements(account)->'users';
    if not coalesce((cfg->>'on')::boolean,false) or
      (not exists(select from workspace_members x left join workspace_invitations i on i.member_id=x.id where x.owner_id=account and x.email=m.email and (x.state='active' or (x.state='invited' and i.expires_at>now())))
       and member_seats(account)>=(cfg->>'limit')::bigint) then raise exception 'Member allowance reached'; end if;
    update workspace_members set state='active' where id=_id;
  elsif _action='remove' then
    delete from workspace_invitations where member_id=_id;
    update workspace_members set state='removed' where id=_id;
  else raise exception 'Invalid membership transition';
  end if;
  insert into workspace_membership_audit(member_id,actor_id,event) values(_id,_actor,_action);
end $$;
revoke all on function public.manage_workspace_member(uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.manage_workspace_member(uuid,uuid,text,text,text) to service_role;

-- Keep legacy user_id as the account owning the record and charging its plan.
alter table public.home_items add column created_by uuid references auth.users(id) on delete set null;
alter table public.home_items alter column created_by set default auth.uid();
create function public.stamp_item_creator() returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if tg_op='INSERT' and auth.uid() is not null then new.created_by:=auth.uid(); end if;
  if tg_op='UPDATE' and new.created_by is distinct from old.created_by and auth.uid() is not null then raise exception 'Record author is immutable'; end if;
  return new;
end $$;
create trigger item_creator before insert or update of created_by on public.home_items for each row execute function public.stamp_item_creator();

-- The narrow boolean policy predicate checks both accounts' suspension state without
-- exposing either profile. It never accepts a caller-supplied acting user.
create function public.member_record_access(_owner uuid,_workspace uuid,_section text,_id uuid,_property uuid)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select _section in ('my-home','locations','rooms','assets','equipment','vehicles','documents','warranties','renewals','maintenance','services','tasks','insurance')
     and exists(select 1 from workspace_members m
       join profiles actor on actor.id=m.user_id and not actor.suspended
       join profiles owner_profile on owner_profile.id=m.owner_id and not owner_profile.suspended
       where m.user_id=auth.uid() and m.owner_id=_owner and m.workspace_id is not distinct from _workspace and m.state='active'
       and (m.assignment_id is null or m.assignment_id in (_id,_property)))
$$;
revoke all on function public.member_record_access(uuid,uuid,text,uuid,uuid) from public,anon;
grant execute on function public.member_record_access(uuid,uuid,text,uuid,uuid) to authenticated;
create policy member_read_records on public.home_items for select to authenticated using(public.member_record_access(user_id,workspace_id,section,id,property_id));
create policy member_create_records on public.home_items for insert to authenticated with check(created_by=auth.uid() and public.member_record_access(user_id,workspace_id,section,id,property_id));
create policy member_edit_records on public.home_items for update to authenticated using(public.member_record_access(user_id,workspace_id,section,id,property_id)) with check(public.member_record_access(user_id,workspace_id,section,id,property_id));

create view matrixkeep_mail.membership_queue as
  select i.dispatch_id,m.email,m.display_name,m.role,coalesce(nullif(w.name,''),nullif(o.org_name,''),nullif(o.household,''),'a shared workspace') workspace_name,
         coalesce(nullif(p.display_name,''),'A workspace administrator') inviter_name
  from public.workspace_invitations i join public.workspace_members m on m.id=i.member_id
  join public.profiles o on o.id=m.owner_id and not o.suspended
  left join public.profiles p on p.id=m.invited_by left join public.workspaces w on w.id=m.workspace_id
  where m.state='invited' and i.expires_at>now() and i.delivery_state='queued';
revoke all on matrixkeep_mail.membership_queue from public,anon,authenticated;
grant select on matrixkeep_mail.membership_queue to matrixkeep_mail_sender;

create function matrixkeep_mail.claim_membership_message(_dispatch uuid,_hash text) returns boolean
language sql security definer set search_path='' as $$
  with claimed as (update public.workspace_invitations set delivery_state='claimed',token_hash=_hash
    where dispatch_id=_dispatch and delivery_state='queued' and expires_at>now() returning 1) select exists(select from claimed)
$$;
create function matrixkeep_mail.finish_membership_message(_dispatch uuid,_sent boolean) returns void
language sql security definer set search_path='' as $$
  update public.workspace_invitations set delivery_state=case when _sent then 'sent' else 'uncertain' end
    where dispatch_id=_dispatch and delivery_state='claimed'
$$;
revoke all on function matrixkeep_mail.claim_membership_message(uuid,text),matrixkeep_mail.finish_membership_message(uuid,boolean) from public,anon,authenticated;
grant execute on function matrixkeep_mail.claim_membership_message(uuid,text),matrixkeep_mail.finish_membership_message(uuid,boolean) to matrixkeep_mail_sender;

create function public.membership_usage(_owner uuid) returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('used', member_seats(_owner),
   'limit',account_entitlements(_owner)->'users'->'limit',
   'active',count(distinct m.user_id) filter(where m.state='active'),
   'pending',count(*) filter(where m.state='invited' and i.expires_at>now()))
 from workspace_members m left join workspace_invitations i on i.member_id=m.id where m.owner_id=_owner
$$;
revoke all on function public.membership_usage(uuid) from public,anon,authenticated;
grant execute on function public.membership_usage(uuid) to service_role;
