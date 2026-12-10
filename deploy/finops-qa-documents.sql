-- Staging only. Disposable synthetic QA document samples, never customer data.
create table public.finops_qa_documents (
 path text primary key check(path ~ '^[0-9]+/(individual|business)-UI-(Bill|Subscription|Provider)[.](html|pdf|docx)$'),
 data text not null check(length(data)<1000000)
);
alter table public.finops_qa_documents enable row level security;
revoke all on public.finops_qa_documents from public,anon,authenticated;
grant insert,select,update,delete on public.finops_qa_documents to service_role;
