create function public.save_workspace_passport(_actor uuid,_owner uuid,_workspace uuid,_id uuid,_title text,_subtitle text,
 _fields jsonb,_candidate uuid,_related uuid[],_due date) returns uuid
language plpgsql security invoker set search_path=public,pg_temp as $$
declare assignment uuid; passport uuid; candidate spend_candidates;
begin
 perform pg_advisory_xact_lock(hashtextextended(_owner::text,1));
 perform workspace_allowance_account(_actor,_owner,_workspace);
 if _actor=_owner then return save_spend_passport(_owner,_workspace,_id,_title,_subtitle,_fields,_candidate,_related,_due); end if;
 select assignment_id into strict assignment from workspace_members where owner_id=_owner and user_id=_actor and workspace_id is not distinct from _workspace and state='active';
 if _id is not null and not exists(select from home_items where id=_id and section='subscriptions' and user_id=_owner and workspace_id is not distinct from _workspace and (assignment is null or property_id=assignment)) then raise exception 'Passport unavailable'; end if;
 if exists(select from unnest(_related) r where not exists(select from home_items h where h.id=r and h.user_id=_owner and h.workspace_id is not distinct from _workspace and h.section in ('my-home','locations','rooms','assets','equipment','vehicles','documents','warranties','renewals','maintenance','services','tasks','insurance') and (assignment is null or h.id=assignment or h.property_id=assignment))) then raise exception 'Related record unavailable'; end if;
 if _candidate is not null then
   select * into strict candidate from spend_candidates where id=_candidate and user_id=_actor and workspace_id is not distinct from _workspace for update;
   if candidate.state not in ('likely','needs_review') then raise exception 'Candidate already reviewed'; end if;
 end if;
 passport:=save_spend_passport(_owner,_workspace,_id,_title,_subtitle,_fields,null,_related,_due);
 if _id is null then update home_items set created_by=_actor,property_id=assignment where id=passport; end if;
 if assignment is not null then update home_items set property_id=assignment where user_id=_owner and section='renewals' and id in (select target_item_id from record_links where source_item_id=passport and relationship_type='SUBSCRIPTION_RENEWAL'); end if;
 if _candidate is not null then
   update spend_candidates set state='confirmed',passport_id=passport,reviewed_at=now() where id=_candidate;
   insert into spend_events(passport_id,kind,facts,evidence_id) values(passport,'link',jsonb_build_object('source',candidate.source),_candidate);
 end if;
 return passport;
end $$;
revoke all on function public.save_workspace_passport(uuid,uuid,uuid,uuid,text,text,jsonb,uuid,uuid[],date) from public,anon,authenticated;
grant execute on function public.save_workspace_passport(uuid,uuid,uuid,uuid,text,text,jsonb,uuid,uuid[],date) to service_role;
create policy member_read_passports on public.home_items for select to authenticated using(section='subscriptions' and public.member_record_access(user_id,workspace_id,'assets',id,property_id));
