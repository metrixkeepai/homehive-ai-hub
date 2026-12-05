alter table public.spend_providers add column auth_setup text check (auth_setup in ('managed','per_user','custom'));
create or replace view public.spend_catalogue with (security_invoker=true) as
select p.key,p.name,p.categories,p.auth_type,p.logo_path,p.summary,p.config_key,p.tier,p.capabilities,p.visible,p.featured,p.updated_at,
case when p.categories && array['productivity','storage','ai','communication'] then 0 else 1 end as individual_rank,
case when p.categories && array['crm','accounting','iam','dev-tools'] then 0 else 1 end as business_rank,
concat_ws(' ',p.name,p.key,array_to_string(p.categories,' '),case when p.key='aws' then 'Amazon Web Services' when p.key='microsoft' then 'Microsoft 365' end) as search_text,p.auth_setup from public.spend_providers p;
