-- An opaque dispatch reference survives auth callbacks. Only the verified recipient can redeem it.
create table public.membership_acceptance_receipts (
  dispatch_id uuid primary key,
  token_hash text not null unique,
  member_id uuid not null references public.workspace_members(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade
);
alter table public.membership_acceptance_receipts enable row level security;
revoke all on public.membership_acceptance_receipts from public,anon,authenticated;
grant select,insert on public.membership_acceptance_receipts to service_role;
create function public.membership_link_reference(_hash text) returns uuid
language sql stable security invoker set search_path=public,pg_temp as $$
 select dispatch_id from workspace_invitations where token_hash=_hash
 union all select dispatch_id from membership_acceptance_receipts where token_hash=_hash limit 1
$$;
create function public.join_member_invitation(_actor uuid,_reference uuid) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare inv workspace_invitations; m workspace_members; account uuid; joined uuid;
begin
 select w.owner_id into account from workspace_invitations i join workspace_members w on w.id=i.member_id where i.dispatch_id=_reference;
 if account is not null then perform pg_advisory_xact_lock(hashtextextended(account::text,1)); end if;
 select * into inv from workspace_invitations where dispatch_id=_reference;
 if inv.member_id is null then
   select w.* into m from membership_acceptance_receipts r join workspace_members w on w.id=r.member_id
    where r.dispatch_id=_reference and r.actor_id=_actor and w.user_id=_actor and w.state='active';
   if found then return jsonb_build_object('state','already_joined','id',m.id); end if;
   return jsonb_build_object('state','revoked');
 end if;
 select * into m from workspace_members where id=inv.member_id;
 if m.state <> 'invited' then return jsonb_build_object('state','revoked'); end if;
 if inv.expires_at<=now() then return jsonb_build_object('state','expired'); end if;
 if not member_email_matches(_actor,m.email,true) then return jsonb_build_object('state','wrong_account'); end if;
 joined:=accept_member_invitation(_actor,inv.token_hash);
 insert into membership_acceptance_receipts values(inv.dispatch_id,inv.token_hash,joined,_actor);
 return jsonb_build_object('state','joined','id',joined);
end $$;
revoke all on function public.membership_link_reference(text),public.join_member_invitation(uuid,uuid) from public,anon,authenticated;
grant execute on function public.membership_link_reference(text),public.join_member_invitation(uuid,uuid) to service_role;
create or replace function public.member_email_matches(_id uuid,_email text,_verified boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select from auth.users u where u.id=_id and lower(trim(u.email))=lower(trim(_email))
   and (not _verified or u.email_confirmed_at is not null))
$$;
