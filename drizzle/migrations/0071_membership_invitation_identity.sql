-- Compare a single server-supplied identity without granting access to the auth directory.
create function public.member_email_matches(_id uuid,_email text,_verified boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select from auth.users u where u.id=_id and lower(u.email)=lower(trim(_email))
   and (not _verified or u.email_confirmed_at is not null))
$$;
revoke all on function public.member_email_matches(uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.member_email_matches(uuid,text,boolean) to service_role;
create or replace function public.issue_member_invitation(_actor uuid,_owner uuid,_workspace uuid,_email text,_name text,_role text,_assignment uuid,_hash text,_resend boolean)
returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare m workspace_members; cfg jsonb; recipient text := lower(trim(_email)); is_resend boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(_owner::text,1));
  if _workspace is not null and not exists(select from workspaces where id=_workspace and owner_id=_owner) then raise exception 'Workspace unavailable'; end if;
  if not exists(select from profiles where id=_actor and not suspended) or not exists(select from profiles where id=_owner and not suspended) or (_actor<>_owner and not exists(select from workspace_members where owner_id=_owner and workspace_id is not distinct from _workspace and user_id=_actor and state='active' and role='admin' and (assignment_id is null or assignment_id=_assignment))) then raise exception 'Administrator required'; end if;
  if public.member_email_matches(_owner,recipient,false) then raise exception 'Owner already occupies a seat'; end if;
  if _assignment is not null and not exists(select from home_items where id=_assignment and user_id=_owner and workspace_id is not distinct from _workspace and section in ('my-home','locations')) then raise exception 'Assignment unavailable'; end if;
  select * into m from workspace_members where owner_id=_owner and workspace_id is not distinct from _workspace and email=recipient for update;
  if m.id is not null and _actor<>_owner and not exists(select from workspace_members a where a.user_id=_actor and a.owner_id=_owner and a.workspace_id is not distinct from _workspace and a.state='active' and a.role='admin' and (a.assignment_id is null or a.assignment_id=m.assignment_id)) then raise exception 'Administrator required'; end if;
  is_resend := m.state='invited';
  if m.state in ('active','inactive') then raise exception 'Membership already exists'; end if;
  cfg:=account_entitlements(_owner)->'users';
  if not coalesce((cfg->>'on')::boolean,false) then raise exception 'Member allowance unavailable'; end if;
  if not exists(select from workspace_members x left join workspace_invitations i on i.member_id=x.id where x.owner_id=_owner and x.email=recipient and (x.state='active' or (x.state='invited' and i.expires_at>now())))
    and member_seats(_owner)>=(cfg->>'limit')::bigint then raise exception 'Member allowance reached'; end if;
  if not _resend and is_resend and exists(select from workspace_invitations where member_id=m.id and expires_at>now()) then return m.id; end if;
  insert into workspace_members(owner_id,workspace_id,email,display_name,role,state,assignment_id,invited_by)
   values(_owner,_workspace,recipient,_name,_role,'invited',_assignment,_actor)
   on conflict(owner_id,workspace_id,email) do update set display_name=excluded.display_name,role=excluded.role,state='invited',user_id=null,joined_at=null,assignment_id=excluded.assignment_id,invited_by=_actor,invited_at=now() returning * into m;
  insert into workspace_invitations(member_id,token_hash,expires_at) values(m.id,_hash,now()+interval '7 days')
    on conflict(member_id) do update set token_hash=excluded.token_hash,expires_at=excluded.expires_at,dispatch_id=gen_random_uuid(),delivery_state='queued';
  insert into workspace_membership_audit(member_id,actor_id,event) values(m.id,_actor,case when is_resend then 'resent' else 'invited' end);
  return m.id;
end $$;
create or replace function public.accept_member_invitation(_actor uuid,_hash text) returns uuid
language plpgsql security invoker set search_path=public,pg_temp as $$
declare m workspace_members; account uuid; cfg jsonb; active_seats bigint;
begin
  select x.owner_id into account from workspace_members x join workspace_invitations i on i.member_id=x.id where i.token_hash=_hash;
  if account is null then raise exception 'Invitation unavailable'; end if;
  perform pg_advisory_xact_lock(hashtextextended(account::text,1));
  select x.* into m from workspace_members x join workspace_invitations i on i.member_id=x.id
   where public.member_email_matches(_actor,x.email,true) and i.token_hash=_hash and i.expires_at>now() and x.state='invited' for update of x;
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
revoke all on function public.issue_member_invitation(uuid,uuid,uuid,text,text,text,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.issue_member_invitation(uuid,uuid,uuid,text,text,text,uuid,text,boolean) to service_role;
create or replace function public.issue_member_invitation(_actor uuid,_owner uuid,_workspace uuid,_email text,_name text,_role text,_assignment uuid,_hash text)
returns uuid language sql security invoker set search_path='' as $$
 select public.issue_member_invitation(_actor,_owner,_workspace,_email,_name,_role,_assignment,_hash,true)
$$;
create or replace function public.membership_seat_usage(_owner uuid) returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('used', member_seats(_owner),
   'sera_used',(select coalesce(sum(units),0) from operation_reservations where user_id=_owner and feature='sera' and created_at>=date_trunc('month',now() at time zone 'UTC') at time zone 'UTC'),
   'sera_limit',account_entitlements(_owner)->'sera_questions'->'limit',
   'limit',account_entitlements(_owner)->'users'->'limit',
   'active',count(distinct m.user_id) filter(where m.state='active'),
   'inactive',count(distinct m.user_id) filter(where m.state='inactive'),
   'pending',count(*) filter(where m.state='invited' and i.expires_at>now()))
 from workspace_members m left join workspace_invitations i on i.member_id=m.id where m.owner_id=_owner
$$;
