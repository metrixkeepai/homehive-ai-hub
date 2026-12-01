-- Server entry points pass the authenticated actor separately from the selected account.
create function public.workspace_allowance_account(_actor uuid,_owner uuid,_workspace uuid) returns uuid
language plpgsql stable security invoker set search_path=public,pg_temp as $$
begin
  if _actor is null or _owner is null or not exists(select from profiles where id=_actor and not suspended)
    or not exists(select from profiles where id=_owner and not suspended)
    or (_workspace is not null and not exists(select from workspaces where id=_workspace and owner_id=_owner))
    or (_actor<>_owner and not exists(select from workspace_members where owner_id=_owner and workspace_id is not distinct from _workspace and state='active' and user_id=_actor))
  then raise exception 'Workspace unavailable'; end if;
  return _owner;
end $$;
create function public.reserve_workspace_operation(_actor uuid,_owner uuid,_workspace uuid,_feature text,_units int,_estimate numeric default null)
returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  -- Match membership lifecycle lock, after the existing global budget lock.
  perform pg_advisory_xact_lock(8102026);
  perform pg_advisory_xact_lock(hashtextextended(_owner::text,1));
  perform workspace_allowance_account(_actor,_owner,_workspace);
  if _estimate is null then return reserve_operation(_owner,_workspace,_feature,_units); end if;
  return reserve_ai_operation(_owner,_workspace,_feature,_units,_estimate);
end $$;
revoke all on function public.workspace_allowance_account(uuid,uuid,uuid), public.reserve_workspace_operation(uuid,uuid,uuid,text,int,numeric) from public,anon,authenticated;
grant execute on function public.workspace_allowance_account(uuid,uuid,uuid), public.reserve_workspace_operation(uuid,uuid,uuid,text,int,numeric) to service_role;
CREATE FUNCTION public.workspace_sera_retrieve(_owner uuid,_workspace uuid,_property uuid,_intent jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $$
WITH scoped AS NOT MATERIALIZED (
 SELECT h.* FROM public.home_items h WHERE h.user_id=_owner
 AND h.workspace_id IS NOT DISTINCT FROM _workspace AND (_property IS NULL OR h.id=_property OR h.property_id=_property)
), terms AS (SELECT to_tsquery('simple',string_agg(CASE w WHEN 'fridge' THEN '(''fridge'' | ''refrigerator'')' WHEN 'tv' THEN '(''tv'' | ''television'')' ELSE quote_literal(w) END,' & ')) q FROM jsonb_array_elements_text(_intent->'words') w WHERE w ~ '^[[:alnum:]]{1,64}$'),
anchors AS (
 SELECT h.id, ts_rank(public.sera_keywords(h.title,h.section,h.subtitle,h.fields),t.q) rank
 FROM scoped h CROSS JOIN terms t WHERE t.q IS NOT NULL AND
 (public.sera_keywords(h.title,h.section,h.subtitle,h.fields) @@ t.q
 OR EXISTS (SELECT FROM public.evidence_files f WHERE f.item_id=h.id AND to_tsvector('simple',f.name) @@ t.q)
 OR EXISTS (SELECT FROM scoped p WHERE p.id=h.property_id AND to_tsvector('simple',p.title) @@ t.q))
), edges AS (
 SELECT DISTINCT CASE WHEN l.source_item_id=a.id THEN l.target_item_id ELSE l.source_item_id END AS id
 FROM (SELECT id FROM anchors ORDER BY rank DESC,id LIMIT 12) a JOIN public.record_links l ON a.id IN(l.source_item_id,l.target_item_id)
 WHERE l.user_id=_owner AND l.workspace_id IS NOT DISTINCT FROM _workspace AND l.confirmed AND _intent->>'mode'='related'
), matches AS (
 SELECT h.*, a.rank,dt.due FROM scoped h LEFT JOIN anchors a ON a.id=h.id CROSS JOIN terms t
 LEFT JOIN LATERAL (SELECT min(f->>1) due FROM jsonb_array_elements(h.fields) f
 WHERE lower(f->>0) IN ('expiry date','renewal date','end date','due date','next service date','next due date','service due date')
 AND f->>1 ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND f->>1 >= current_date::text) dt ON _intent->>'mode'='due'
 WHERE (t.q IS NULL OR a.id IS NOT NULL OR h.id IN (SELECT id FROM edges))
 AND (_intent->>'section' IS NULL OR h.section=_intent->>'section')
 AND (_intent->>'source' IS NULL OR EXISTS (SELECT FROM jsonb_array_elements(h.fields) f WHERE lower(f->>0) IN ('source','captured via') AND (lower(f->>1)=lower(_intent->>'source') OR (_intent->>'source'='email' AND lower(f->>1) IN ('gmail','outlook','import email')))))
 AND (_intent->>'mode'<>'missing_warranty' OR (h.section='assets' AND NOT EXISTS(SELECT FROM public.record_links l JOIN scoped w ON w.id=CASE WHEN l.source_item_id=h.id THEN l.target_item_id ELSE l.source_item_id END WHERE h.id IN(l.source_item_id,l.target_item_id) AND l.confirmed AND w.section='warranties') AND NOT EXISTS(SELECT FROM jsonb_array_elements(h.fields) f WHERE lower(f->>0) LIKE '%warranty%' AND btrim(f->>1)<>'')))
 AND (_intent->>'mode'<>'recent' OR h.created_at>=date_trunc('week',now()))
 AND (_intent->>'mode'<>'due' OR dt.due BETWEEN (CASE WHEN _intent->>'window'='next_month' THEN (date_trunc('month',current_date)+interval '1 month')::date ELSE current_date END)::text
 AND (CASE _intent->>'window' WHEN 'next_month' THEN (date_trunc('month',current_date)+interval '2 months - 1 day')::date WHEN 'this_month' THEN (date_trunc('month',current_date)+interval '1 month - 1 day')::date ELSE current_date+90 END)::text)
), limited AS (SELECT id,title,section,subtitle,fields,due FROM matches ORDER BY due,rank DESC NULLS LAST,created_at DESC,id LIMIT 12),
groups AS (SELECT coalesce(p.title,'Unassigned') title,count(*) n FROM matches m LEFT JOIN scoped p ON p.id=m.property_id WHERE _intent->>'mode' IN ('group','missing_warranty') GROUP BY m.property_id,p.title ORDER BY n DESC,title LIMIT 12)
 , money AS (SELECT m.id,f->>1 v FROM matches m LEFT JOIN LATERAL(SELECT f FROM jsonb_array_elements(m.fields) f WHERE lower(f->>0) IN('price','purchase price','total','premium','purchase amount') ORDER BY CASE lower(f->>0) WHEN 'total' THEN 0 ELSE 1 END LIMIT 1) f ON true WHERE _intent->>'mode'='sum'), amounts AS(SELECT CASE WHEN v ~ '^(£|GBP ?)' THEN 'GBP' WHEN v ~ '^(€|EUR ?)' THEN 'EUR' WHEN v ~ '^USD ?' THEN 'USD' END currency,CASE WHEN v ~ '^(£|€|GBP ?|EUR ?|USD ?)([0-9]+|[0-9]{1,3}(,[0-9]{3})+)(\.[0-9]{1,2})?$' THEN regexp_replace(v,'[^0-9.]','','g')::numeric END amount FROM money), totals AS (SELECT currency,sum(amount) amount,count(*) n FROM amounts WHERE currency IS NOT NULL AND amount IS NOT NULL GROUP BY currency)
SELECT jsonb_build_object('sums',coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM totals x),'[]'::jsonb),'total',(SELECT count(*) FROM matches),'rows',coalesce((SELECT jsonb_agg(to_jsonb(l)) FROM limited l),'[]'::jsonb),'groups',coalesce((SELECT jsonb_agg(to_jsonb(g)) FROM groups g),'[]'::jsonb))
$$;
revoke all on function public.workspace_sera_retrieve(uuid,uuid,uuid,jsonb) from public,anon; grant execute on function public.workspace_sera_retrieve(uuid,uuid,uuid,jsonb) to authenticated;
create or replace function public.membership_usage(_owner uuid) returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('used', member_seats(_owner),
   'sera_used',(select coalesce(sum(units),0) from operation_reservations where user_id=_owner and feature='sera' and created_at>=date_trunc('month',now() at time zone 'UTC') at time zone 'UTC'),
   'sera_limit',account_entitlements(_owner)->'sera_questions'->'limit',
   'limit',account_entitlements(_owner)->'users'->'limit',
   'active',count(distinct m.user_id) filter(where m.state='active'),
   'pending',count(*) filter(where m.state='invited' and i.expires_at>now()))
 from workspace_members m left join workspace_invitations i on i.member_id=m.id where m.owner_id=_owner
$$;

-- The path's first segment is the billing owner. Item visibility remains subject to home_items RLS.
create function public.shared_evidence_item(_path text) returns boolean language sql stable security invoker set search_path=public,pg_temp as $$
  select exists(select from home_items h where h.id::text=split_part(_path,'/',2)
    and h.user_id::text=split_part(_path,'/',1) and h.user_id<>auth.uid()
    and member_record_access(h.user_id,h.workspace_id,h.section,h.id,h.property_id))
$$;
revoke all on function public.shared_evidence_item(text) from public,anon;
grant execute on function public.shared_evidence_item(text) to authenticated;
create policy member_evidence_read on storage.objects for select to authenticated using(bucket_id='evidence' and public.shared_evidence_item(name));
create policy member_evidence_insert on storage.objects for insert to authenticated with check(bucket_id='evidence' and public.shared_evidence_item(name));
create policy member_file_read on public.evidence_files for select to authenticated using(item_id::text=split_part(path,'/',2) and user_id::text=split_part(path,'/',1) and public.shared_evidence_item(path));
create policy member_file_insert on public.evidence_files for insert to authenticated with check(item_id::text=split_part(path,'/',2) and user_id::text=split_part(path,'/',1) and size>=0 and public.shared_evidence_item(path));
