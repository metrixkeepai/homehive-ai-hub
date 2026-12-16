-- On the isolated RDS clone after compatibility schemas and before Drizzle.
BEGIN READ ONLY;
DO $$
BEGIN
  IF current_database() <> 'matrixkeep' OR current_user <> 'mk_migrate'
     OR EXISTS (SELECT FROM pg_extension WHERE extname IN ('pg_cron','pg_net','supabase_vault'))
     OR NOT EXISTS (SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
     OR to_regclass('auth.users') IS NULL OR to_regclass('storage.objects') IS NULL
     OR to_regprocedure('auth.uid()') IS NULL OR to_regprocedure('auth.role()') IS NULL
     OR to_regprocedure('storage.foldername(text)') IS NULL
     OR NOT EXISTS (SELECT FROM pg_class WHERE oid='storage.objects'::regclass AND relrowsecurity)
     OR NOT EXISTS (SELECT FROM storage.buckets WHERE id='evidence' AND public IS FALSE)
     OR (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon','authenticated') AND NOT rolbypassrls AND NOT rolsuper AND NOT rolcanlogin)<>2
     OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='mk_tick' AND NOT rolsuper AND NOT rolbypassrls)
     OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='matrixkeep_mail_sender' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls)
     OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role' AND NOT rolcanlogin)
     OR EXISTS (SELECT FROM auth.users) OR EXISTS (SELECT FROM storage.objects)
  THEN RAISE EXCEPTION 'Unsafe or incomplete empty staging target'; END IF;
END $$;
ROLLBACK;
