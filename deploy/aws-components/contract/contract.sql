-- For the isolated disposable PostgreSQL 17 instance only.
DO $$ BEGIN
  IF current_setting('server_version_num')::int / 10000 <> 17
    OR current_database() <> 'matrixkeep' THEN
    RAISE EXCEPTION 'Expected CI database';
  END IF;
END $$;
CREATE TABLE public.mk_contract (
  owner_id uuid PRIMARY KEY DEFAULT auth.uid(),
  label text NOT NULL CHECK(length(label) BETWEEN 1 AND 20)
);
ALTER TABLE public.mk_contract ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mk_contract FORCE ROW LEVEL SECURITY;
CREATE POLICY mine ON public.mk_contract FOR ALL TO authenticated
  USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.mk_contract TO authenticated;
CREATE FUNCTION public.mk_contract_count() RETURNS integer
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
  AS $$ SELECT count(*)::integer FROM public.mk_contract $$;
REVOKE ALL ON FUNCTION public.mk_contract_count() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mk_contract_count() TO authenticated;

CREATE FUNCTION public.mk_decimal(amount numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=''
AS $$ SELECT amount $$;
REVOKE ALL ON FUNCTION public.mk_decimal(numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mk_decimal(numeric) TO authenticated;
