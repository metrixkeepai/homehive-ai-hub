-- Personal and business passports share the existing home_items identity and graph.
insert into public.feature_flags(key,name,description,enabled,rollout)
values ('subscription_intelligence','Subscription intelligence','Recurring commitments and connected apps',false,100)
on conflict (key) do nothing;

create table public.spend_qa_users(user_id uuid primary key references auth.users on delete cascade);
create table public.spend_candidates (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users on delete cascade,
 workspace_id uuid references public.workspaces on delete cascade,
 source text not null check(source in ('google_mail','outlook','documents','provider')),
 evidence_key text not null, facts jsonb not null check(jsonb_typeof(facts)='object'),
 state text not null default 'likely' check(state in ('likely','needs_review','ignored','confirmed')),
 passport_id uuid references public.home_items on delete set null,
 created_at timestamptz not null default now(), reviewed_at timestamptz,
 unique nulls not distinct(user_id,workspace_id,source,evidence_key)
);
create index spend_candidate_queue on public.spend_candidates(user_id,workspace_id,state,created_at desc);
create table public.spend_events (
 id uuid primary key default gen_random_uuid(), passport_id uuid not null references public.home_items on delete cascade,
 kind text not null check(kind in ('created','edited','payment','price_change','archived','renewal','link')),
 facts jsonb not null, evidence_id uuid references public.spend_candidates on delete set null,
 event_date date not null default current_date, created_at timestamptz not null default now(),
 unique(passport_id,kind,evidence_id)
);
create index spend_events_history on public.spend_events(passport_id,event_date desc);
create table public.spend_providers (
 key text primary key, name text not null, categories text[] not null default '{}',
 auth_type text, logo_path text, summary text, config_key text unique,
 tier text not null default 'Coming soon' check(tier in ('MatrixKeep Certified','Available','Beta','Coming soon')),
 capabilities text[] not null default '{}', visible boolean not null default false,
 featured boolean not null default false, updated_at timestamptz not null default now()
);
create index spend_providers_search on public.spend_providers(visible,name,key);
create table public.spend_connections (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users on delete cascade,
 workspace_id uuid references public.workspaces on delete cascade, provider text not null references public.spend_providers(key),
 config_key text not null, remote_id text, status text not null default 'pending'
 check(status in ('pending','connected','attention','disconnecting')),
 expires_at timestamptz not null default now()+interval '30 minutes', created_at timestamptz not null default now(),
 synced_at timestamptz, records_found integer not null default 0,
 unique nulls not distinct(user_id,workspace_id,provider), unique(config_key,remote_id)
);
create index spend_connections_account on public.spend_connections(user_id,workspace_id,status);

alter table public.spend_qa_users enable row level security;
alter table public.spend_candidates enable row level security;
alter table public.spend_events enable row level security;
alter table public.spend_providers enable row level security;
alter table public.spend_connections enable row level security;
revoke all on public.spend_qa_users, public.spend_candidates,public.spend_events,public.spend_providers,public.spend_connections from public,anon,authenticated;
grant all on public.spend_qa_users,public.spend_candidates,public.spend_events,public.spend_providers,public.spend_connections to service_role;
grant select on public.spend_events,public.spend_candidates to authenticated;
create policy spend_candidate_owner on public.spend_candidates for select to authenticated
 using (user_id=auth.uid() and public.can_access_workspace(workspace_id));
create policy spend_event_owner on public.spend_events for select to authenticated
 using (exists(select 1 from public.home_items i where i.id=passport_id and i.user_id=auth.uid() and public.can_access_workspace(i.workspace_id)));

-- The server creates or updates passport, renewal, relationships and evidence as one transaction.
create policy spend_server_insert on public.home_items as restrictive for insert to authenticated with check(section <> 'subscriptions');
create policy spend_server_update on public.home_items as restrictive for update to authenticated using(section <> 'subscriptions') with check(section <> 'subscriptions');
create policy spend_server_delete on public.home_items as restrictive for delete to authenticated using(section <> 'subscriptions');

with limits(plan_key,passports,apps,paid,business) as (values
 ('free',10,1,false,false),('home',50,3,true,false),('plus',250,10,true,false),('family',500,20,true,false),
 ('business_free',20,2,false,true),('business_starter',100,5,true,true),('business',500,20,true,true),
 ('business_pro',2500,50,true,true),('business_scale',10000,150,true,true),
 ('enterprise',null,null,true,true),('whitelabel',null,null,true,true))
update public.plan_defaults d set entitlements=jsonb_build_object(
 'subscriptions',jsonb_build_object('on',true,'unit','count','limit',l.passports),
 'connected_apps',jsonb_build_object('on',true,'unit','count','limit',l.apps),
 'subscription_email_discovery',jsonb_build_object('on',l.paid),
 'subscription_spend_insights',jsonb_build_object('on',l.paid),
 'saas_usage_intelligence',jsonb_build_object('on',l.business and l.paid),
 'subscription_cancellation',jsonb_build_object('on',l.paid),
 'subscription_optimization',jsonb_build_object('on',l.paid)
) || d.entitlements from limits l where l.plan_key=d.plan_key;

CREATE OR REPLACE FUNCTION public.enforce_item_capacity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE ent jsonb; feature text; cap numeric; used bigint; cfg jsonb;
BEGIN
  -- Stable lock serializes concurrent inserts and moves across all of an account's workspaces.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text, 1));
  IF NEW.workspace_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM public.workspaces WHERE id = NEW.workspace_id AND owner_id = NEW.user_id) THEN
    RAISE EXCEPTION 'Workspace unavailable' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.section IS DISTINCT FROM OLD.section) THEN
    RAISE EXCEPTION 'Record scope is immutable' USING ERRCODE = '42501';
  END IF;
  ent := public.account_entitlements(NEW.user_id);
  IF octet_length(NEW.fields::text) > 65536 OR jsonb_typeof(NEW.fields) <> 'array' THEN RAISE EXCEPTION 'Invalid record fields'; END IF;
  IF TG_OP = 'UPDATE' THEN RETURN NEW; END IF;
  feature := CASE NEW.section
    WHEN 'my-home' THEN 'properties' WHEN 'properties' THEN 'properties'
    WHEN 'rooms' THEN 'rooms' WHEN 'assets' THEN 'assets' WHEN 'equipment' THEN 'equipment'
    WHEN 'vehicles' THEN 'vehicles' WHEN 'documents' THEN 'documents' WHEN 'locations' THEN 'locations'
    WHEN 'team' THEN 'users' WHEN 'family' THEN 'users' WHEN 'departments' THEN 'departments'
    WHEN 'insurance' THEN 'insurance_evidence_inventory'
    WHEN 'contracts' THEN 'contract_management' WHEN 'certificates' THEN 'certificate_tracking'
    WHEN 'subscriptions' THEN 'subscriptions'
    WHEN 'suppliers' THEN 'supplier_records'
    WHEN 'warranties' THEN 'assets' WHEN 'renewals' THEN 'assets'
    WHEN 'services' THEN 'assets' WHEN 'maintenance' THEN 'assets' WHEN 'tasks' THEN 'assets'
    ELSE NULL END;
  IF feature IS NULL THEN RAISE EXCEPTION 'This record type is not available' USING ERRCODE = '42501'; END IF;
  cfg := ent->feature;
  IF coalesce((cfg->>'on')::boolean, false) = false THEN RAISE EXCEPTION 'Plan feature unavailable' USING ERRCODE = '42501'; END IF;
  IF cfg->>'limit' IS NOT NULL THEN
    cap := (cfg->>'limit')::numeric;
    IF cap < 0 THEN RAISE EXCEPTION 'Invalid plan capacity'; END IF;
    SELECT count(*) INTO used FROM public.home_items WHERE user_id = NEW.user_id
      AND (section = NEW.section OR (feature = 'properties' AND section IN ('my-home','properties')));
    IF used >= cap THEN RAISE EXCEPTION 'Plan capacity reached' USING ERRCODE = '42501'; END IF;
  END IF;
  RETURN NEW;
END $$;

create function public.save_spend_passport(_user uuid,_workspace uuid,_id uuid,_title text,_subtitle text,
 _fields jsonb,_candidate uuid,_related uuid[],_due date) returns uuid
language plpgsql security invoker set search_path=public,pg_temp as $$
declare target uuid; candidate public.spend_candidates; old_fields jsonb; renewal uuid; related_id uuid;
 price_old jsonb; price_new jsonb; previous_status text;
begin
 perform pg_advisory_xact_lock(hashtextextended(_user::text,1));
 if _workspace is not null and not exists(select 1 from workspaces where id=_workspace and owner_id=_user)
 then raise exception 'Workspace unavailable'; end if;
 if not coalesce(((account_entitlements(_user)->'subscriptions')->>'on')::boolean,false)
 then raise exception 'Plan feature unavailable'; end if;
 if _candidate is not null then
   select * into strict candidate from spend_candidates where id=_candidate and user_id=_user and workspace_id is not distinct from _workspace for update;
   if candidate.state='confirmed' then return candidate.passport_id; end if;
   if candidate.state='ignored' then raise exception 'Candidate dismissed'; end if;
 end if;
 if _id is null then
   insert into home_items(user_id,workspace_id,section,title,subtitle,fields)
   values(_user,_workspace,'subscriptions',_title,_subtitle,_fields) returning id into target;
 else
   select id,fields into strict target,old_fields from home_items where id=_id and user_id=_user
     and workspace_id is not distinct from _workspace and section='subscriptions' for update;
   update home_items set title=_title,subtitle=_subtitle,fields=_fields where id=target;
 end if;
 insert into spend_events(passport_id,kind,facts,evidence_id) values(target,case when _id is null then 'created' else 'edited' end,
    jsonb_build_object('source',coalesce(candidate.source,'manual')), _candidate);
 if old_fields is not null then
   select jsonb_object_agg(f->>0,f->1) into price_old from jsonb_array_elements(old_fields) f;
   select jsonb_object_agg(f->>0,f->1) into price_new from jsonb_array_elements(_fields) f;
   if price_old->>'Currency'=price_new->>'Currency' and price_old->>'Frequency'=price_new->>'Frequency'
     and (price_old->>'Amount')::numeric <> (price_new->>'Amount')::numeric then
     insert into spend_events(passport_id,kind,facts,evidence_id) values(target,'price_change',jsonb_build_object(
        'previous',price_old->>'Amount','current',price_new->>'Amount','currency',price_new->>'Currency'),_candidate);
   end if;
 end if;
 foreach related_id in array coalesce(_related,'{}'::uuid[]) loop
   if not exists(select 1 from home_items where id=related_id and user_id=_user and workspace_id is not distinct from _workspace and id<>target)
   then raise exception 'Related record unavailable'; end if;
   insert into record_links(user_id,workspace_id,source_item_id,target_item_id,relationship_type)
   values(_user,_workspace,target,related_id,'RELATED_TO') on conflict do nothing;
 end loop;
 select l.target_item_id into renewal from record_links l where l.source_item_id=target and l.relationship_type='SUBSCRIPTION_RENEWAL';
 if _due is not null then
   if renewal is null then
     insert into home_items(user_id,workspace_id,section,title,subtitle,fields) values(_user,_workspace,'renewals',_title,'Subscription renewal',
       jsonb_build_array(jsonb_build_array('Renewal date',_due))) returning id into renewal;
     insert into record_links(user_id,workspace_id,source_item_id,target_item_id,relationship_type) values(_user,_workspace,target,renewal,'SUBSCRIPTION_RENEWAL');
   else
     update home_items set title=_title,fields=jsonb_build_array(jsonb_build_array('Renewal date',_due)) where id=renewal;
   end if;
 elsif renewal is not null then
   delete from home_items where id=renewal and user_id=_user and workspace_id is not distinct from _workspace and section='renewals';
 end if;
 if _candidate is not null then
   update spend_candidates set state='confirmed',passport_id=target,reviewed_at=now() where id=_candidate;
 end if;
 return target;
end $$;
revoke all on function public.save_spend_passport(uuid,uuid,uuid,text,text,jsonb,uuid,uuid[],date) from public,anon,authenticated;
grant execute on function public.save_spend_passport(uuid,uuid,uuid,text,text,jsonb,uuid,uuid[],date) to service_role;

create table public.spend_connection_events (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users on delete cascade,
 workspace_id uuid references public.workspaces on delete cascade, provider text not null, action text not null,
 event_key text not null unique, created_at timestamptz not null default now()
);
alter table public.spend_connection_events enable row level security;
revoke all on public.spend_connection_events from public,anon,authenticated;
grant all on public.spend_connection_events to service_role;

create function public.reserve_spend_connection(_user uuid,_workspace uuid,_provider text) returns uuid
language plpgsql security invoker set search_path=public,pg_temp as $$
declare provision spend_providers; quota jsonb; used bigint; lease uuid;
begin
 perform pg_advisory_xact_lock(hashtextextended(_user::text,1));
 if _workspace is not null and not exists(select from workspaces where id=_workspace and owner_id=_user) then raise exception 'Workspace unavailable'; end if;
 select * into strict provision from spend_providers where key=_provider and visible and tier <> 'Coming soon' and config_key is not null and 'AUTH'=any(capabilities);
 delete from spend_connections where user_id=_user and status='pending' and expires_at<=now();
 quota:=account_entitlements(_user)->'connected_apps';
 select (select count(*) from app_user_connections where user_id=_user)+(select count(*) from spend_connections where user_id=_user) into used;
 if not coalesce((quota->>'on')::boolean,false) or used >= (quota->>'limit')::int then raise exception 'Connected app allowance reached'; end if;
 insert into spend_connections(user_id,workspace_id,provider,config_key)
 values(_user,_workspace,_provider,provision.config_key) returning id into lease;
 return lease;
end $$;
revoke all on function public.reserve_spend_connection(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.reserve_spend_connection(uuid,uuid,text) to service_role;
