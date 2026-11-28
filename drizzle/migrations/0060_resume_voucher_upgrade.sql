-- Reopening an unpaid upgrade reuses its capacity and its single-use Stripe coupon.
CREATE FUNCTION public.reserve_upgrade_voucher(_user uuid, _plan text, _interval text, _environment text, _subscription text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE h public.checkout_voucher_holds; v public.vouchers; selected text;
BEGIN
 IF NOT EXISTS (SELECT FROM public.runtime_limits WHERE singleton AND billing_environment=_environment)
 THEN RAISE EXCEPTION 'Billing environment mismatch'; END IF;
 SELECT code INTO selected FROM public.checkout_voucher_selection WHERE user_id=_user AND plan=_plan;
 IF NOT FOUND THEN RETURN NULL; END IF;
 v:=public.checked_voucher(_user,selected,_plan);
 SELECT * INTO h FROM public.checkout_voucher_holds WHERE user_id=_user AND code=v.code
   AND plan=_plan AND environment=_environment AND billing_interval=_interval AND state='reserved'
   AND target_subscription=_subscription AND coupon_id IS NOT NULL AND expires_at>now()
 FOR UPDATE;
 IF NOT FOUND THEN RETURN public.reserve_checkout_voucher(_user,_plan,_interval,_environment); END IF;
 IF h.terms->>'type' IS DISTINCT FROM v.benefit_type OR (h.terms->>'value')::numeric IS DISTINCT FROM v.benefit_value
 OR (h.terms->>'months')::int IS DISTINCT FROM v.duration_months
 OR (v.benefit_ends_on IS NOT NULL AND (h.terms->>'end')::timestamptz IS DISTINCT FROM ((v.benefit_ends_on+1)::timestamp AT TIME ZONE 'UTC'))
 THEN RAISE EXCEPTION 'Voucher terms changed'; END IF;
 RETURN h.terms||jsonb_build_object('id',h.id,'expires',floor(extract(epoch FROM h.expires_at)),
   'coupon',h.coupon_id,'boundSession',h.session_id);
END $$;
REVOKE ALL ON FUNCTION public.reserve_upgrade_voucher(uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_upgrade_voucher(uuid,text,text,text,text) TO service_role;
