"""Append checksums and category evidence to the original register without editing it."""
import csv,subprocess,sys,io
from pathlib import Path
d=Path(__file__).resolve().parent
data=subprocess.check_output([sys.executable,d/'register.py'],text=True)
rows=list(csv.DictReader(io.StringIO(data)))
out=csv.DictWriter(sys.stdout,fieldnames=list(rows[0])+['Review targets'],lineterminator='\n')
out.writeheader()
for r in rows:
    targets={'Auth':'GoTrue / token expiry / cross-tenant denial','RLS':'RDS policy / tenant negative tests','PostgREST':'JWT RPC / database grant comparison','Storage':'Storage API / private evidence / signed URL expiry','AI':'OpenAI / quota / evidence','Realtime':'websocket lifecycle','Stripe':'sandbox / entitlements','worker':'task retry and idempotency'}
    r['Review targets']=' | '.join(targets[s] for s in r['Source signals'].split(',') if s) or 'Manual review of deployed scope'
    out.writerow(r)
