-- Temporary transfer of synthetic QA screenshots only. Originals remain in the private QA bucket.
create table public.finops_qa_media(
 path text primary key check(path ~ '^[0-9]+/(Admin|[a-zA-Z0-9-]+)[.]png$'),
 data text not null check(length(data)<2800000),created_at timestamptz default now()
);
alter table public.finops_qa_media enable row level security;
revoke all on public.finops_qa_media from public,anon,authenticated;
grant select,insert,update,delete on public.finops_qa_media to service_role;
