-- Preserve existing subject selection. Include confirmed subscription links in the same workspace.
create or replace function public.passport_records(_subject uuid)
returns setof public.home_items language sql stable security invoker set search_path=public,pg_temp as $$
  select r.* from public.home_items s
  join public.home_items r on r.user_id=s.user_id and r.workspace_id is not distinct from s.workspace_id and r.id<>s.id
  where s.id=_subject and s.user_id=auth.uid()
    and case when r.section='subscriptions' then exists (
      select 1 from public.record_links l where l.confirmed and l.relationship_type='RELATED_TO'
        and l.user_id=s.user_id and l.workspace_id is not distinct from s.workspace_id
        and ((l.source_item_id=s.id and l.target_item_id=r.id) or (l.target_item_id=s.id and l.source_item_id=r.id)))
    when s.section in ('my-home','locations') then r.property_id=s.id
    else exists(select 1 from public.record_links l where l.relationship_type<>'SAME_SOURCE'
      and ((l.source_item_id=s.id and l.target_item_id=r.id) or (l.target_item_id=s.id and l.source_item_id=r.id))) end
$$;
