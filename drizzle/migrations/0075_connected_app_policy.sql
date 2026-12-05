-- Publish the owner-approved entitlement without changing prices or other plan terms.
do $$
declare term record; previous plan_versions; next_version integer; policy jsonb;
begin
 lock table plan_versions in share row exclusive mode;
 for term in select * from (values ('free',1),('home',3),('plus',10),('family',20),
  ('business_free',2),('business_starter',5),('business',20),('business_pro',50),
  ('business_scale',150)) terms(key,cap)
 loop
  policy:=jsonb_build_object('on',true,'limit',term.cap,'unit','count');
  select * into previous from plan_versions where plan_key=term.key and status='approved' order by version desc limit 1;
  if not found then
   -- A fresh database may not have published its first catalogue yet.
   update plan_defaults set entitlements=entitlements||jsonb_build_object('connected_apps',policy)
    where plan_key=term.key and not entitlements ? 'connected_apps';
   continue;
  end if;
  if previous.entitlements ? 'connected_apps' then continue; end if;
  select max(version)+1 into next_version from plan_versions where plan_key=term.key;
  update plan_versions set status='archived' where plan_key=term.key and status='approved';
  insert into plan_versions(plan_key,version,name,audience,monthly,yearly,capacity,benefits,entitlements,status,notes)
  values(term.key,next_version,previous.name,previous.audience,previous.monthly,previous.yearly,previous.capacity,previous.benefits,
   coalesce(previous.entitlements,'{}')||jsonb_build_object('connected_apps',policy),'approved',
   format('Owner-approved Release A publication by %s: connected_apps added, limit %s; previous version %s.',current_user,term.cap,previous.version));
 end loop;
end $$;
create function public.valid_connected_app_policy(policy jsonb) returns boolean
language sql immutable security invoker set search_path=pg_catalog as $$
 select coalesce(jsonb_typeof(policy->'on')='boolean' and
   (policy->'on'='false'::jsonb or
    ((policy->>'unit' is null or policy->>'unit'='count') and
     (policy->'limit'='null'::jsonb or
      (jsonb_typeof(policy->'limit')='number' and policy->>'limit' ~ '^[0-9]+$')))),false)
$$;
create or replace function public.gate_native_connection() returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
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
 if not valid_connected_app_policy(q) then
   raise log 'MatrixKeep entitlement configuration failure: connected_apps';
   raise exception using errcode='MK001',message='Connected apps plan configuration unavailable';
 end if;
 if not (q->>'on')::boolean or (not held and connected_app_usage(new.account_id)>=(q->>'limit')::numeric) then
   raise exception 'Connected app allowance reached';
 end if;
 return new;
end $$;
create or replace function public.approve_catalogue_version(_id uuid,_admin uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v public.plan_versions; prior jsonb;
BEGIN
 SELECT * INTO STRICT v FROM public.plan_versions WHERE id=_id FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=_admin AND role='super_admin') THEN RAISE EXCEPTION 'Admin required'; END IF;
 perform pg_advisory_xact_lock(hashtextextended(v.plan_key,713));
 select entitlements->'connected_apps' into prior from public.plan_versions
 where plan_key=v.plan_key and status='approved' order by version desc limit 1;
 if (prior is not null or v.entitlements ? 'connected_apps' or v.audience in ('individual','business')) and not public.valid_connected_app_policy(v.entitlements->'connected_apps') then
   raise exception 'Connected apps plan configuration unavailable';
 end if;
 INSERT INTO public.plan_defaults(plan_key,entitlements) VALUES(v.plan_key,coalesce(v.entitlements,'{}'::jsonb)) ON CONFLICT DO NOTHING;
 UPDATE public.plan_versions SET status='archived' WHERE plan_key=v.plan_key AND id<>v.id AND status='approved';
 UPDATE public.plan_versions SET status='approved' WHERE id=_id;
 INSERT INTO public.admin_audit_log(admin_id,action,target,details) VALUES (_admin,'plan_version_approved',v.plan_key,jsonb_build_object('version',v.version,'previous_connected_apps',prior,'new_connected_apps',v.entitlements->'connected_apps'));
END $$;
