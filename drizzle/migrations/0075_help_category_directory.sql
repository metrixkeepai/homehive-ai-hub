-- Keep existing article URLs and category IDs when expanding the seeded directory.
insert into public.help_categories (slug, name, sort_order, published) values
  ('getting-started', 'Getting Started', 0, true),
  ('add-anything', 'Add Anything', 1, true),
  ('property-belongings', 'Properties and Assets', 2, true),
  ('vehicles', 'Vehicles', 3, true),
  ('protection-paperwork', 'Documents', 4, true),
  ('warranties', 'Warranties', 5, true),
  ('insurance', 'Insurance', 6, true),
  ('renewals', 'Renewals', 7, true),
  ('care-activity', 'Maintenance', 8, true),
  ('tasks-services', 'Tasks and Services', 9, true),
  ('family-team', 'Family and Team', 10, true),
  ('sera-ai', 'Sera AI', 11, true),
  ('integrations', 'Integrations', 12, true),
  ('subscription-billing', 'Subscription and Billing', 13, true),
  ('digital-passport', 'Digital Passport', 14, true),
  ('security', 'Account and Security', 15, true),
  ('troubleshooting', 'Troubleshooting', 16, true)
on conflict (slug) do update set name = excluded.name, sort_order = excluded.sort_order;

insert into public.help_articles (category_id, slug, title, summary, body, published)
select c.id, v.slug, v.title, v.summary, v.body, true
from (values
  ('vehicles', 'record-vehicle-details', 'Record vehicle details', 'Add the registration number and link supporting evidence.', 'Open Vehicles in your workspace and select an existing vehicle or add one. Record its make, model and registration. Reopen the vehicle to review its details.'),
  ('warranties', 'find-warranty-evidence', 'Find warranty evidence', 'Keep coverage dates with the receipt.', 'Open Warranties and choose the item. Check its recorded expiry date against the warranty terms. Keep the receipt with the relevant asset so you can find it when making a claim.'),
  ('insurance', 'find-an-insurance-policy', 'Find an insurance policy', 'Keep the provider and policy evidence together.', 'Open Insurance and choose the policy. Check the provider, the insured item and any attached policy document. Refer to the original policy for coverage and exclusions.'),
  ('renewals', 'track-a-renewal-date', 'Track a renewal date', 'Keep the next decision date in your workspace.', 'Check the renewal notice for the renewal date and cancellation deadline. Open Renewals and record the date you need to act. Reopen the entry to check it against the notice.'),
  ('tasks-services', 'organise-tasks-and-services', 'Organise tasks and services', 'Track work that needs attention.', 'Use Tasks for an action you need to complete. Use Services to record a service arrangement. Include the relevant property or asset when recording the work.')
) as v(category_slug, slug, title, summary, body)
join public.help_categories c on c.slug = v.category_slug
on conflict (slug) do nothing;
