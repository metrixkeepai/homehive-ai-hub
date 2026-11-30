-- Mobile-only staging registration and deletion-request storage.
BEGIN;
CREATE SCHEMA IF NOT EXISTS matrixkeep_mobile;
REVOKE ALL ON SCHEMA matrixkeep_mobile FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS matrixkeep_mobile.devices (
  token text PRIMARY KEY CHECK(length(token) BETWEEN 32 AND 4096),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK(platform IN ('ios','android')),
  environment text NOT NULL CHECK(environment IN ('staging','candidate')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS matrixkeep_mobile.push_sent(id text PRIMARY KEY,lease_until timestamptz NOT NULL,sent_at timestamptz);
CREATE TABLE IF NOT EXISTS matrixkeep_mobile.deletions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  requested_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE matrixkeep_mobile.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE matrixkeep_mobile.deletions ENABLE ROW LEVEL SECURITY;
ALTER TABLE matrixkeep_mobile.push_sent ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION public.request_mobile_account_deletion() RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE requested timestamptz;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 INSERT INTO matrixkeep_mobile.deletions(user_id) VALUES(auth.uid())
 ON CONFLICT(user_id) DO UPDATE SET user_id=EXCLUDED.user_id RETURNING requested_at INTO requested;
 RETURN requested;
END $$;
CREATE OR REPLACE FUNCTION public.register_mobile_push(p_platform text,p_token text,p_environment text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR p_environment IS DISTINCT FROM 'staging' OR p_token IS NULL OR length(p_token) NOT BETWEEN 32 AND 4096 OR p_token !~ '^[a-zA-Z0-9_:.%-]+$' THEN RAISE EXCEPTION 'Invalid device'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=auth.uid() AND suspended IS NOT TRUE) THEN RAISE EXCEPTION 'Account unavailable'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(auth.uid()::text,0));
 IF (SELECT count(*) FROM matrixkeep_mobile.devices WHERE user_id=auth.uid() AND token<>p_token)>=12 THEN RAISE EXCEPTION 'Device limit reached'; END IF;
 INSERT INTO matrixkeep_mobile.devices(token,user_id,platform,environment) VALUES(p_token,auth.uid(),p_platform,p_environment)
 ON CONFLICT(token) DO UPDATE SET user_id=EXCLUDED.user_id,platform=EXCLUDED.platform,environment=EXCLUDED.environment,updated_at=now();
END $$;
CREATE OR REPLACE FUNCTION public.unregister_mobile_push(p_token text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 DELETE FROM matrixkeep_mobile.devices WHERE user_id=auth.uid() AND token=p_token;
$$;
REVOKE ALL ON ALL TABLES IN SCHEMA matrixkeep_mobile FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_mobile_account_deletion(),public.register_mobile_push(text,text,text),public.unregister_mobile_push(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_mobile_account_deletion(),public.register_mobile_push(text,text,text),public.unregister_mobile_push(text) TO authenticated;
COMMIT;
