-- Only the original invitation may complete password setup for an Auth identity it provisioned.
create table matrixkeep_mail.member_onboarding (
  dispatch_id uuid primary key references public.workspace_invitations(dispatch_id) on delete cascade,
  verifier text not null check(length(verifier)=64),
  ready boolean not null default false,
  failures integer not null default 0,
  locked_until timestamptz,
  change_nonce uuid
);
alter table matrixkeep_mail.member_onboarding enable row level security;
revoke all on matrixkeep_mail.member_onboarding from public, anon, authenticated, matrixkeep_mail_sender;
create or replace function matrixkeep_mail.drop_replaced_credential() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from matrixkeep_mail.invitation_credentials where dispatch_id=old.dispatch_id;
  delete from matrixkeep_mail.member_onboarding where dispatch_id=old.dispatch_id;
  return new;
end $$;

create function public.prepare_member_delivery(_actor uuid,_owner uuid,_workspace uuid,_email text,_name text,_role text,_assignment uuid,_resend boolean,_dispatch uuid,_hash text,_envelope text,_verifier text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare member uuid; inv public.workspace_invitations; identity auth.users; prep boolean;
begin
  member:=public.issue_member_invitation(_actor,_owner,_workspace,_email,_name,_role,_assignment,_hash,_resend);
  select * into strict inv from public.workspace_invitations where member_id=member for update;
  if inv.token_hash=_hash then
    update public.workspace_invitations set dispatch_id=_dispatch where member_id=member;
    select * into identity from auth.users where lower(trim(email))=lower(trim(_email));
    if identity.id is null or identity.raw_app_meta_data->>'mk_onboarding_member'=member::text then
      insert into public.workspace_membership_audit(member_id,actor_id,event) values(member,_actor,'temporary_credential_issued');
      insert into matrixkeep_mail.member_onboarding(dispatch_id,verifier) values(_dispatch,_verifier);
      insert into matrixkeep_mail.invitation_credentials values(_dispatch,_envelope);
    end if;
  end if;
  select exists(select from matrixkeep_mail.member_onboarding o join public.workspace_invitations i using(dispatch_id)
    where i.member_id=member and not o.ready) into prep;
  return jsonb_build_object('member',member,'provision',prep);
end $$;
create function public.finish_member_provisioning(_member uuid) returns void language plpgsql security definer set search_path='' as $$
declare inv public.workspace_invitations; identity auth.users;
begin
  select * into inv from public.workspace_invitations where member_id=_member for update;
  if not found then return; end if;
  select u.* into strict identity from auth.users u join public.workspace_members m on lower(trim(u.email))=m.email where m.id=_member;
  if identity.raw_app_meta_data->>'mk_onboarding_member'=_member::text then
    update matrixkeep_mail.member_onboarding set ready=true where dispatch_id=inv.dispatch_id;
  else
    -- Independent signup won the race. Deliver an ordinary invitation.
    delete from matrixkeep_mail.member_onboarding where dispatch_id=inv.dispatch_id;
    delete from matrixkeep_mail.invitation_credentials where dispatch_id=inv.dispatch_id;
  end if;
end $$;
create or replace function matrixkeep_mail.claim_invitation_delivery(_dispatch uuid,_hash text)
returns table(envelope text) language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.workspace_invitations where dispatch_id=_dispatch for update;
  if exists(select from matrixkeep_mail.member_onboarding where dispatch_id=_dispatch and not ready) then return; end if;
  if matrixkeep_mail.claim_membership_message(_dispatch,_hash) then
    return query select (select c.envelope from matrixkeep_mail.invitation_credentials c where c.dispatch_id=_dispatch);
  end if;
end $$;
create function public.check_member_password(_dispatch uuid,_email text,_verifier text,_link_hash text,_change boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o matrixkeep_mail.member_onboarding; identity_id uuid; nonce uuid;
begin
  select t.* into o from matrixkeep_mail.member_onboarding t
    join public.workspace_invitations i using(dispatch_id) join public.workspace_members m on m.id=i.member_id
    where t.dispatch_id=_dispatch and m.email=lower(trim(_email)) and i.expires_at>now() and m.state='invited' and t.ready and i.token_hash=_link_hash for update of t;
  if not found then return jsonb_build_object('state','ordinary'); end if;
  if o.locked_until>now() then return jsonb_build_object('state','invalid'); end if;
  if o.verifier<>_verifier then
    update matrixkeep_mail.member_onboarding set failures=(failures+1)%5,
      locked_until=case when failures=4 then now()+interval '15 minutes' end where dispatch_id=_dispatch;
    return jsonb_build_object('state','invalid');
  end if;
  select u.id into identity_id from auth.users u join public.workspace_invitations i on i.member_id::text=u.raw_app_meta_data->>'mk_onboarding_member'
    where i.dispatch_id=_dispatch and lower(trim(u.email))=lower(trim(_email));
  if identity_id is null then return jsonb_build_object('state','ordinary'); end if;
  if _change then
    nonce:=gen_random_uuid();
    update matrixkeep_mail.member_onboarding set change_nonce=nonce where dispatch_id=_dispatch;
  end if;
  return jsonb_build_object('state','change','identity',identity_id,'nonce',nonce);
end $$;
-- The Auth password update itself must arbitrate cancellation, replacement and recovery races.
create function matrixkeep_mail.check_password_transition() returns trigger
language plpgsql security definer set search_path='' as $$
declare member text:=old.raw_app_meta_data->>'mk_onboarding_member'; nonce text:=new.raw_app_meta_data->>'mk_password_change';
begin
  -- GoTrue updates the password and the application metadata in separate
  -- statements inside the same transaction. Preserve proof across those statements.
  if member is not null and new.encrypted_password is distinct from old.encrypted_password then
    perform set_config('matrixkeep.onboarding_change',old.id::text||':'||member,true);
    new.raw_app_meta_data:=new.raw_app_meta_data-'mk_onboarding_member';
  end if;
  if nonce is not null then
    member:=new.raw_app_meta_data->>'mk_onboarding_member';
    if member is null then member:=split_part(current_setting('matrixkeep.onboarding_change',true),':',2); end if;
    if member is null or current_setting('matrixkeep.onboarding_change',true) is distinct from old.id::text||':'||member then raise exception 'Password setup unavailable'; end if;
    perform 1 from public.workspace_invitations i join matrixkeep_mail.member_onboarding o using(dispatch_id)
      join public.workspace_members m on m.id=i.member_id
      where i.member_id::text=member and o.change_nonce::text=nonce and o.ready and i.expires_at>now()
      and m.state='invited' and m.email=lower(trim(old.email)) for update of i,o;
    if not found then raise exception 'Password setup unavailable'; end if;
    insert into public.workspace_membership_audit(member_id,actor_id,event) values(member::uuid,old.id,'password_onboarding_completed');
    new.raw_app_meta_data:=new.raw_app_meta_data-'mk_onboarding_member'-'mk_password_change';
  end if;
  return new;
end $$;
create trigger membership_password_transition before update on auth.users
for each row when (old.raw_app_meta_data ? 'mk_onboarding_member' or new.raw_app_meta_data ? 'mk_password_change')
execute function matrixkeep_mail.check_password_transition();
revoke all on function matrixkeep_mail.check_password_transition(), public.prepare_member_delivery(uuid,uuid,uuid,text,text,text,uuid,boolean,uuid,text,text,text), public.finish_member_provisioning(uuid),public.check_member_password(uuid,text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.prepare_member_delivery(uuid,uuid,uuid,text,text,text,uuid,boolean,uuid,text,text,text), public.finish_member_provisioning(uuid),public.check_member_password(uuid,text,text,text,boolean) to service_role;

create function matrixkeep_mail.retry_invitation_delivery(_dispatch uuid) returns void
language sql security definer set search_path='' as $$
 update public.workspace_invitations set delivery_state='queued' where dispatch_id=_dispatch and delivery_state='claimed' and expires_at>now()
$$;
revoke all on function matrixkeep_mail.retry_invitation_delivery(uuid) from public,anon,authenticated;
grant execute on function matrixkeep_mail.retry_invitation_delivery(uuid) to matrixkeep_mail_sender;
create or replace function matrixkeep_mail.erase_expired_invitation_credentials() returns void
language plpgsql security definer set search_path='' as $$
begin
  delete from matrixkeep_mail.invitation_credentials c using public.workspace_invitations i where c.dispatch_id=i.dispatch_id and i.expires_at<=now();
  delete from matrixkeep_mail.member_onboarding o using public.workspace_invitations i where o.dispatch_id=i.dispatch_id and i.expires_at<=now();
end $$;

create function public.member_setup_pending(_members uuid[]) returns table(id uuid)
language sql stable security definer set search_path='' as $$
 select i.member_id from public.workspace_invitations i join matrixkeep_mail.member_onboarding o using(dispatch_id)
 where i.member_id=any(_members) and i.expires_at>now() and o.ready
$$;
create function matrixkeep_mail.guard_membership_activation() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select from auth.users where id=new.user_id and raw_app_meta_data ? 'mk_onboarding_member') then
    raise exception 'Complete password onboarding before joining';
  end if;
  return new;
end $$;
create trigger membership_activation_password before update of state on public.workspace_members
for each row when(old.state='invited' and new.state='active') execute function matrixkeep_mail.guard_membership_activation();
create function public.member_recovery_recipient(_actor uuid,_id uuid) returns text
language plpgsql security definer set search_path='' as $$
declare m public.workspace_members; address text;
begin
 select * into strict m from public.workspace_members where id=_id and state='active' for update;
 if not exists(select from public.profiles p where p.id=_actor and not p.suspended) or
    (_actor<>m.owner_id and not exists(select from public.workspace_members a where a.user_id=_actor and a.owner_id=m.owner_id
      and a.workspace_id is not distinct from m.workspace_id and a.state='active' and a.role='admin'
      and (a.assignment_id is null or a.assignment_id=m.assignment_id))) then raise exception 'Administrator required'; end if;
 if exists(select from public.workspace_membership_audit where member_id=m.id and event='password_recovery_requested' and at>now()-interval '1 minute') then raise exception 'Try again later'; end if;
 select u.email into strict address from auth.users u where u.id=m.user_id and u.email_confirmed_at is not null and lower(trim(u.email))=m.email;
 insert into public.workspace_membership_audit(member_id,actor_id,event) values(m.id,_actor,'password_recovery_requested');
 return address;
end $$;
revoke all on function matrixkeep_mail.guard_membership_activation(),public.member_setup_pending(uuid[]),public.member_recovery_recipient(uuid,uuid) from public,anon,authenticated;
grant execute on function public.member_setup_pending(uuid[]),public.member_recovery_recipient(uuid,uuid) to service_role;
