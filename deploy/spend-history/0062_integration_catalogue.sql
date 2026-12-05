-- Publish catalogue descriptions without granting connection or sync capabilities.
update public.spend_providers p set visible=true
where not p.visible and p.tier='Coming soon' and p.config_key is null
and not exists (select 1 from public.admin_audit_log a where a.action='govern_provider' and a.target=p.key)
and p.key not in ('gmail','google-mail','google-drive','google-calendar','outlook','outlook-mail','one-drive','onedrive','microsoft-one-drive');
update public.spend_providers set featured=true
where key in ('aws','microsoft','google-workspace-admin','openai','github','slack','hubspot','salesforce','notion','xero','quickbooks','stripe','dropbox','zoom','jira','linear','shopify','zendesk','intercom')
and not exists (select 1 from public.admin_audit_log a where a.action='govern_provider' and a.target=spend_providers.key);
create view public.spend_catalogue with (security_invoker=true) as
select p.*, case when p.categories && array['productivity','storage','ai','communication'] then 0 else 1 end as individual_rank, case when p.categories && array['crm','accounting','iam','dev-tools'] then 0 else 1 end as business_rank, concat_ws(' ',p.name,p.key,array_to_string(p.categories,' '),
case when p.key='aws' then 'Amazon Web Services' when p.key='microsoft' then 'Microsoft 365' end) as search_text from public.spend_providers p;
create view public.spend_catalogue_facets with (security_invoker=true) as
select category,visible,count(*) as entries from public.spend_providers p cross join lateral
unnest(case when cardinality(p.categories)=0 then array['other'] else p.categories end) as category group by category,visible;
revoke all on public.spend_catalogue,public.spend_catalogue_facets from public,anon,authenticated;
grant select on public.spend_catalogue,public.spend_catalogue_facets to service_role;
