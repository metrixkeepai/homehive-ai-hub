-- The credential belongs to its consenting user. Capacity belongs to the selected account.
alter table public.spend_connections add column account_id uuid references auth.users(id) on delete cascade;
update public.spend_connections set account_id=user_id;
alter table public.spend_connections alter column account_id set not null;
alter table public.spend_connections drop constraint spend_connections_user_id_workspace_id_provider_key;
alter table public.spend_connections add unique nulls not distinct(account_id,user_id,workspace_id,provider);

create function public.connected_app_usage(_account uuid) returns bigint
language sql stable security invoker set search_path=public,pg_temp as $$
 select (select count(*) from app_user_connections where user_id=_account)
      + (select count(*) from spend_connections where account_id=_account and (status<>'pending' or expires_at>now()))
$$;

create function public.reserve_workspace_connection(_actor uuid,_account uuid,_workspace uuid,_provider text) returns uuid
language plpgsql security invoker set search_path=public,pg_temp as $$
declare cfg text; quota jsonb; lease uuid;
begin
 perform pg_advisory_xact_lock(hashtextextended(_account::text,1));
 perform workspace_allowance_account(_actor,_account,_workspace);
 select config_key into strict cfg from spend_providers where key=_provider and visible and tier<>'Coming soon' and config_key is not null and 'AUTH'=any(capabilities);
 delete from spend_connections where account_id=_account and status='pending' and expires_at<=now();
 quota:=account_entitlements(_account)->'connected_apps';
 if not coalesce((quota->>'on')::boolean,false) or connected_app_usage(_account)>=(quota->>'limit')::int then raise exception 'Connected app allowance reached'; end if;
 insert into spend_connections(account_id,user_id,workspace_id,provider,config_key)
 values(_account,_actor,_workspace,_provider,cfg) returning id into lease;
 return lease;
end $$;
create or replace function public.reserve_spend_connection(_user uuid,_workspace uuid,_provider text) returns uuid
language sql security invoker set search_path=public,pg_temp as $$
 select reserve_workspace_connection(_user,_user,_workspace,_provider)
$$;
create function public.validate_connector_activation() returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(new.account_id::text,1));
 perform workspace_allowance_account(new.user_id,new.account_id,new.workspace_id);
 if old.status='pending' and old.expires_at<=now() then raise exception 'Connection reservation expired'; end if;
 return new;
end $$;
create trigger validate_connector_activation before update of remote_id on public.spend_connections for each row execute function public.validate_connector_activation();
revoke all on function public.connected_app_usage(uuid),public.reserve_workspace_connection(uuid,uuid,uuid,text), public.validate_connector_activation() from public,anon,authenticated;
grant execute on function public.connected_app_usage(uuid),public.reserve_workspace_connection(uuid,uuid,uuid,text), public.validate_connector_activation() to service_role;
