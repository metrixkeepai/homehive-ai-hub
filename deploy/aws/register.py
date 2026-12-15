"""Rebuild source evidence. Test outcomes are deliberately kept separate."""
import csv,json,re,hashlib,sys
from pathlib import Path
root=Path(__file__).resolve().parents[2]
source=root/'docs/aws-migration/candidates.csv'
rows=list(csv.DictReader(source.open()))
assert len({r['Feature ID'] for r in rows})==len(rows)==763
w=csv.DictWriter(sys.stdout,fieldnames=list(rows[0])+['Source signals','Source SHA256','AWS evidence'])
w.writeheader()
for r in rows:
    p=root/r['Evidence'].split(':')[0]
    data=p.read_bytes() if p.is_file() and p.resolve().is_relative_to(root) else b''
    signals=[k for k,v in {'Auth':rb'\.auth\.|auth\.users','RLS':rb'auth\.uid|CREATE POLICY','PostgREST':rb'\.rpc\(|\.from\(','Storage':rb'storage\.|\.storage','AI':rb'openAI|AI_MODELS','Realtime':rb'\.channel\(','Stripe':rb'stripe','worker':rb'worker|cron\.'}.items() if re.search(v,data,re.I)]
    w.writerow({**r,'Source signals':','.join(signals),'Source SHA256':hashlib.sha256(data).hexdigest() if data else '', 'AWS evidence':''})
