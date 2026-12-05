-- Track the account that authorised a native grant separately from the OAuth principal.
alter table public.app_user_connections add column account_id uuid references auth.users(id), add column workspace_id uuid references public.workspaces(id);
update public.app_user_connections set account_id=user_id;
alter table public.app_user_connections alter column account_id set not null;
alter table public.connector_oauth_requests add column account_id uuid references auth.users(id), add column workspace_id uuid references public.workspaces(id);
update public.connector_oauth_requests set account_id=user_id;
alter table public.connector_oauth_requests alter column account_id set not null;
create index native_connection_account on public.app_user_connections(account_id);
create index native_pending_account on public.connector_oauth_requests(account_id,expires_at);
create function public.native_connector_usage(_account uuid) returns bigint language sql stable security invoker set search_path=public,pg_temp as $$
 select (select count(*) from app_user_connections where account_id=_account) +
  (select count(distinct (r.user_id,r.provider)) from connector_oauth_requests r where r.account_id=_account and r.expires_at>now()
   and not exists(select from app_user_connections c where c.user_id=r.user_id and c.connector_id=r.provider and c.account_id=r.account_id))
$$;
-- Staging extends this function with its additional integration implementation.
create or replace function public.connected_app_usage(_account uuid) returns bigint language sql stable security invoker set search_path=public,pg_temp as $$
 select native_connector_usage(_account) + (select count(*) from spend_connections where account_id=_account and (status<>'pending' or expires_at>now()))
$$;
create function public.gate_native_connection() returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
declare p text; q jsonb; existing app_user_connections; held boolean;
begin
 new.account_id:=coalesce(new.account_id,new.user_id);
 perform pg_advisory_xact_lock(hashtextextended(new.account_id::text,1));
 perform workspace_allowance_account(new.user_id,new.account_id,new.workspace_id);
 if tg_table_name='app_user_connections' then p:=new.connector_id; else p:=new.provider; end if;
 select * into existing from app_user_connections where user_id=new.user_id and connector_id=p;
 if found then
   if existing.account_id<>new.account_id or existing.workspace_id is distinct from new.workspace_id then raise exception 'Provider already connected in another workspace'; end if;
   return new;
 end if;
 select exists(select from connector_oauth_requests where user_id=new.user_id and provider=p and account_id=new.account_id and workspace_id is not distinct from new.workspace_id and expires_at>now()) into held;
 q:=account_entitlements(new.account_id)->'connected_apps';
 if q is not null and (not coalesce((q->>'on')::boolean,false) or (not held and connected_app_usage(new.account_id)>=(q->>'limit')::int)) then
   raise exception 'Connected app allowance reached';
 end if;
 return new;
end $$;
create trigger native_hold_capacity before insert on public.connector_oauth_requests for each row execute function public.gate_native_connection();
create trigger native_grant_capacity before insert on public.app_user_connections for each row execute function public.gate_native_connection();
revoke all on function public.gate_native_connection(),public.native_connector_usage(uuid),public.connected_app_usage(uuid) from public,anon,authenticated;
grant execute on function public.gate_native_connection(),public.native_connector_usage(uuid),public.connected_app_usage(uuid) to service_role;

alter table public.connector_oauth_requests add column claimed boolean not null default false;
grant update(claimed) on public.connector_oauth_requests to service_role;

create function public.native_connection_account(_actor uuid,_provider text) returns uuid
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare c app_user_connections;
begin
 select * into c from app_user_connections where user_id=_actor and connector_id=_provider;
 if not found then return _actor; end if;
 return workspace_allowance_account(_actor,c.account_id,c.workspace_id);
end $$;
revoke all on function public.native_connection_account(uuid,text) from public,anon,authenticated;
grant execute on function public.native_connection_account(uuid,text) to service_role;

create function public.native_scope_immutable() returns trigger language plpgsql as $$
begin
 if row(new.account_id,new.workspace_id,new.user_id,new.connector_id) is distinct from row(old.account_id,old.workspace_id,old.user_id,old.connector_id) then raise exception 'Connection scope cannot change'; end if;
 return new;
end $$;
create trigger preserve_native_scope before update on public.app_user_connections for each row execute function public.native_scope_immutable();
create function public.consume_native_hold() returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 delete from connector_oauth_requests where user_id=new.user_id and account_id=new.account_id and workspace_id is not distinct from new.workspace_id and provider=new.connector_id and claimed;
 return new;
end $$;
create trigger consume_native_hold after insert or update of connection_key_ciphertext on public.app_user_connections for each row execute function public.consume_native_hold();
