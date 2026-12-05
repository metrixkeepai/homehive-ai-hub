-- Individual and Business usage views consume the same aggregate, with no tenant record contents.
alter function public.membership_usage(uuid) rename to membership_seat_usage;
create function public.membership_usage(_owner uuid) returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
with ent as (select account_entitlements(_owner) e), items as (
 select case when section='my-home' then 'properties' else section end k,count(*) n
 from home_items where user_id=_owner group by 1
), operations as (
 select case feature when 'capture' then 'ai_captures' when 'speech' then 'ai_captures' when 'sera' then 'sera_questions'
 when 'voice' then 'sera_voice_minutes' when 'video' then 'room_video_scans' when 'share' then 'secure_shares' end k,sum(units) n
 from operation_reservations where user_id=_owner and created_at>=date_trunc('month',now() at time zone 'UTC') at time zone 'UTC' group by 1
), used as (
 select * from items union all select * from operations union all select 'connected_apps',connected_app_usage(_owner)
 union all select 'storage',coalesce(sum(coalesce((metadata->>'size')::numeric,(metadata->>'contentLength')::numeric,0)),0)
 from storage.objects where bucket_id='evidence' and split_part(name,'/',1)=_owner::text
), meters as (
 select k.key,jsonb_build_object('used', coalesce((select sum(n) from used where used.k=k.key),0),
 'limit',case when k.key='storage' then (v->>'limit')::numeric * case v->>'unit' when 'GB' then 1073741824 when 'TB' then 1099511627776 else 1048576 end else (v->>'limit')::numeric end,
 'unit',case when k.key='storage' then 'bytes' else v->>'unit' end) value
 from ent cross join lateral jsonb_each(e) as k(key,v)
 where k.key in ('assets','equipment','vehicles','documents','rooms','properties','locations','departments','storage','ai_captures','sera_voice_minutes','room_video_scans','secure_shares','connected_apps','subscriptions') and coalesce((v->>'on')::boolean,false)
)
select membership_seat_usage(_owner)||jsonb_build_object('meters',coalesce(jsonb_object_agg(key,value),'{}'::jsonb)) from meters
$$;
revoke all on function public.membership_usage(uuid) from public,anon,authenticated;
grant execute on function public.membership_usage(uuid) to service_role;
