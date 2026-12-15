-- Run only through an existing authorised read-only SQL session. No row data.
BEGIN READ ONLY;
SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS ledger_present,
       to_regclass('cron.job') IS NOT NULL AS cron_present;
SELECT extname,extversion FROM pg_extension ORDER BY 1;
SELECT created_at,hash FROM drizzle.__drizzle_migrations ORDER BY 1;
COMMIT;
-- Only if cron_present and authorised. No command, host, user or database.
-- SELECT jobname,schedule,active FROM cron.job WHERE jobname LIKE 'matrixkeep-%';
