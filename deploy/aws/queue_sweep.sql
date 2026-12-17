-- Apply only after the staging mail views and least-privilege mk_dispatch role exist.
-- No recipients, identifiers or payloads leave the database.
BEGIN;
CREATE OR REPLACE FUNCTION mk_worker.ready_queues()
RETURNS TABLE(queue text, slot bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 WITH slot AS (SELECT (floor(extract(epoch from statement_timestamp()) / 300) * 300)::bigint AS stamp)
 SELECT 'mail', stamp FROM slot
 WHERE EXISTS(SELECT FROM matrixkeep_mail.membership_queue)
    OR EXISTS(SELECT FROM matrixkeep_mail.messages)
    -- Reminders can stay due after successful submission. The sender's
    -- claim is keyed by JSON.stringify([environment,kind,occurrence,source]).
    -- Skip any existing claim, including uncertain SMTP outcomes. A new due
    -- date produces a different key. The sender still re-checks ownership.
    OR EXISTS(
      SELECT FROM matrixkeep_mail.due_reminders r
      WHERE NOT EXISTS (
        SELECT FROM matrixkeep_mail.delivery d
        WHERE d.delivery_key = encode(sha256(convert_to(
          '["staging",' || to_json(r.kind::text)::text || ',' ||
          to_json(r.source_id::text || ':' || r.due::text)::text || ',' ||
          to_json(r.source_id::text)::text || ']', 'UTF8')), 'hex')
      )
    )
 UNION ALL
 SELECT 'connector', stamp FROM slot
 WHERE EXISTS (
    SELECT FROM public.connector_checks k
    JOIN public.app_user_connections c ON c.user_id=k.user_id AND c.connector_id=k.provider
    WHERE NOT c.reconnect_required AND k.requested
    AND (k.leased_until IS NULL OR k.leased_until < now())
 );
$$;
REVOKE ALL ON FUNCTION mk_worker.ready_queues() FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA mk_worker TO mk_dispatch;
GRANT EXECUTE ON FUNCTION mk_worker.ready_queues() TO mk_dispatch;
COMMIT;
