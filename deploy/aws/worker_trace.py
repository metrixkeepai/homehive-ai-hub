"""Replay a UTC queue trace without submitting tasks or dropping scheduled work."""
from decimal import Decimal as D
from pilot_cost import estimate, LIMIT

def replay(days, events, window=320, scheduled_seconds=60, extra_usd="0"):
    # Trace rows describe actual dispatch decisions required in a 5-minute slot.
    # Count each lease batch once. A retry must have its own attempt number.
    count, fixed = estimate(days, window, ['tick','review','retention'], scheduled_seconds)
    seen = {}
    extra = D(extra_usd)
    if extra < 0: raise ValueError('Invalid overhead')
    for queue, slot, batch, attempt, seconds in events:
        if queue not in ('mail','connector') or type(slot)!=int or not 0<=slot<days*288:
            raise ValueError('Invalid queue or UTC slot')
        if not batch or type(attempt)!=int or attempt<1 or type(seconds)!=int or seconds<1:
            raise ValueError('Invalid lease or duration')
        key = (queue, batch, attempt)
        if key in seen and seen[key]!=(slot,seconds): raise ValueError('Conflicting duplicate')
        seen[key] = (slot,seconds)
    used = sum(max(60,seconds) for _,seconds in seen.values())
    cost = fixed + extra + D(used)*D('0.02175')/3600
    return dict(launches=count+len(seen), aws=cost, combined=cost+D('3.22'),
                over=cost>LIMIT, queue_seconds=used,
                remaining_minutes=int(max(D(0),LIMIT-cost)*60/D('0.02175')))
