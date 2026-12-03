-- Include audiences available through an active shared workspace. Return no account data.
create or replace function public.member_help_audience(_audience text) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
 select exists (
   select 1 from public.workspace_members m
   join public.profiles actor on actor.id=m.user_id and not actor.suspended
   join public.profiles owner on owner.id=m.owner_id and not owner.suspended
   left join public.workspaces w on w.id=m.workspace_id and w.owner_id=m.owner_id
   where m.user_id=auth.uid() and m.state='active'
   and (m.workspace_id is null or w.id is not null)
   and _audience=case when coalesce(w.type,owner.account_type) in ('business','enterprise')
                      then 'business' else 'individual' end
 );
$$;
revoke all on function public.member_help_audience(text) from public,anon;
grant execute on function public.member_help_audience(text) to authenticated;
alter policy article_read on public.help_articles using (
 published and exists(select 1 from public.help_categories c where c.id=category_id and c.published)
 and (audience='all' or public.member_help_audience(audience) or exists(
  select 1 from public.profiles p where p.id=auth.uid() and not p.suspended and
  audience=case when p.account_type in ('business','enterprise') then 'business' else 'individual' end))
);
