"""Reconcile the 16 Dec staging ledger, tracking exact bytes separately from historical equivalence."""
from pathlib import Path
import hashlib,json,csv,subprocess,sys
base=Path(__file__).resolve().parent
root=base.parents[1]
ledger=json.loads((base/'evidence/migration-ledger.json').read_text())
folder=root/'drizzle/migrations'
journal=json.loads((folder/'meta/_journal.json').read_text())['entries']
sig=hashlib.sha256(','.join(k+':'+v for k,v in sorted(ledger.items()) if int(k)<=1795689602000).encode()).hexdigest()
if sig!='dcc9add4e51970a523e511643fd105b3458fc0785f1677330222a124307ac892' or sig not in (root/'scripts/migrate.mjs').read_text():raise SystemExit('Unknown legacy lineage')
assert len(set(ledger))==69 and len(journal)==77
out=csv.writer(sys.stdout,lineterminator='\n')
out.writerow(['version','file','source_sha256','observed_sha256','reconciliation'])
missing=[];diff={}
for item in journal:
    k=str(item['when']);file=item['tag']+'.sql'
    h=hashlib.sha256((folder/file).read_bytes()).hexdigest()
    old=ledger.get(k)
    if old is None:missing.append(item['idx'])
    elif old!=h:diff[old]=file
    out.writerow([k,file,h,old,'source restoration' if not old else 'exact' if old==h else 'legacy version'])
assert missing==list(range(48,56)) and len(diff)==10
if '--history' in sys.argv:
    def git(*args):return subprocess.check_output(['git','-C',root,*args])
    for item in git('rev-list','--objects','--all','--','drizzle/migrations').decode().splitlines():
        oid,_,path=item.partition(' ')
        if path.endswith('.sql'):
            h=hashlib.sha256(git('cat-file','blob',oid)).hexdigest()
            if h in diff:
                print('HISTORY',diff.pop(h),oid,path,file=sys.stderr)
    print('UNRESOLVED',sorted(diff.values()),file=sys.stderr)
