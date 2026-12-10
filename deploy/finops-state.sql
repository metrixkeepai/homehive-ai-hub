create or replace function public.finops_check_payment() returns trigger language plpgsql set search_path='' as $$
declare i jsonb; paid numeric; refunded numeric;
begin
 if new.bill is null then return new; end if;
 select item into strict i from public.finops_entries where id=new.bill and user_id=new.user_id and workspace_id is not distinct from new.workspace_id and item->>'kind'='Outstanding' for update;
 if new.item->>'currency' <> i->>'currency' then raise exception 'Currency mismatch'; end if;
 select coalesce(sum((item->>'amount')::numeric) filter(where item->>'kind'='Payment'),0),
 coalesce(sum((item->>'amount')::numeric) filter(where item->>'kind'='Refund'),0)
 into paid,refunded from public.finops_entries where bill=new.bill;
 if new.item->>'state'='Cancelled' and paid>0 then raise exception 'Already paid'; end if;
 if new.item->>'kind'='Payment' and (select item->>'state' from public.finops_entries where bill=new.bill and item ? 'state' order by posted desc,id desc limit 1)='Cancelled' then raise exception 'Cancelled'; end if;
 if (new.item->>'kind'='Payment' and paid+(new.item->>'amount')::numeric>(i->>'amount')::numeric)
 or (new.item->>'kind'='Refund' and refunded+(new.item->>'amount')::numeric>paid) then raise exception 'Exceeds balance'; end if;
 return new;
end $$;
