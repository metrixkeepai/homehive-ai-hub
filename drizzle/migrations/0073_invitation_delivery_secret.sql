-- One envelope per mail dispatch. Rotating the dispatch discards the old envelope.
create table matrixkeep_mail.invitation_credentials (
  dispatch_id uuid primary key references public.workspace_invitations(dispatch_id) on delete cascade,
  envelope text not null check (length(envelope) between 48 and 512)
);
alter table matrixkeep_mail.invitation_credentials enable row level security;
revoke all on matrixkeep_mail.invitation_credentials from public, anon, authenticated, matrixkeep_mail_sender;
create function matrixkeep_mail.drop_replaced_credential() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from matrixkeep_mail.invitation_credentials where dispatch_id=old.dispatch_id;
  return new;
end $$;
revoke all on function matrixkeep_mail.drop_replaced_credential() from public;
create trigger drop_replaced_credential before update of dispatch_id on public.workspace_invitations
for each row when (new.dispatch_id<>old.dispatch_id) execute function matrixkeep_mail.drop_replaced_credential();

create function matrixkeep_mail.claim_invitation_delivery(_dispatch uuid,_hash text)
returns table(envelope text) language plpgsql security definer set search_path='' as $$
begin
  if matrixkeep_mail.claim_membership_message(_dispatch,_hash) then
    return query select (select c.envelope from matrixkeep_mail.invitation_credentials c where c.dispatch_id=_dispatch);
  end if;
end $$;
create or replace function matrixkeep_mail.finish_membership_message(_dispatch uuid,_sent boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
  update public.workspace_invitations set delivery_state=case when _sent then 'sent' else 'uncertain' end
    where dispatch_id=_dispatch and delivery_state='claimed';
  if found and _sent then
    delete from matrixkeep_mail.invitation_credentials where dispatch_id=_dispatch;
  end if;
end $$;
create function matrixkeep_mail.erase_expired_invitation_credentials() returns void
language sql security definer set search_path='' as $$
  delete from matrixkeep_mail.invitation_credentials c using public.workspace_invitations i
    where i.dispatch_id=c.dispatch_id and i.expires_at<=now()
$$;
revoke all on function matrixkeep_mail.erase_expired_invitation_credentials(),matrixkeep_mail.claim_invitation_delivery(uuid,text) from public,anon,authenticated;
grant execute on function matrixkeep_mail.erase_expired_invitation_credentials(),matrixkeep_mail.claim_invitation_delivery(uuid,text) to matrixkeep_mail_sender;
