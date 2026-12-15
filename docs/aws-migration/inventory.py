"""Generate source candidates only. Never replace reviewed acceptance evidence."""
import csv, re, json, hashlib, subprocess
from pathlib import Path
from collections import Counter
root=Path(__file__).resolve().parents[2]
out=Path(__file__).parent
sha=subprocess.check_output(['git','-C',root,'rev-parse','HEAD'],text=True).strip()
rows={}
def add(kind,name,path,line=1,**extra):
    key=(kind,name)
    if key not in rows:
        rows[key]={'Feature ID':'MK-'+hashlib.sha256((kind+'|'+name).encode()).hexdigest()[:12],'Module':kind,'Feature name':name,'GCP staging behaviour':'NOT TESTED','AWS implementation status':'BLOCKED','AWS test result':'NOT TESTED','Outstanding issue':'Confirm runtime scope and dependencies',**extra}
    rows[key].setdefault('Evidence',[]).append(f'{path}:{line}')
def scan(path,kind,pattern,**extra):
    s=(root/path).read_text()
    for m in re.finditer(pattern,s,re.M|re.I):
        add(kind,m[1],path,1+s.count('\n',0,m.start()),**extra)
for p in sorted((root/'src/routes').rglob('*.ts*')):
    f=str(p.relative_to(root))
    kind='API' if '/api/' in f else 'Admin route' if 'super-admin' in f else 'App route' if '_authenticated' in f else 'Site route'
    add(kind,f[11:],f,**{'User type':{'Admin route':'Admin or login','App route':'Authenticated'}.get(kind,'Review')})
scan('src/components/hv/data.ts','Section',r'slug:\s*"([^"]+)"')
scan('server/email/catalogue.mjs','Mail',r'^  (\w+): \{',**{'Background job dependency':'Check Auth or mail worker'})
for p in sorted((root/'src').rglob('*.ts*')):
    if '.test.' in p.name: continue
    f=str(p.relative_to(root))
    scan(f,'Server function',r'const\s+(\w+)\s*=\s*createServerFn\(')
    scan(f,'RPC reference',r'''\.rpc\(\s*["']([\w.-]+)["']''')
    scan(f,'Bucket reference',r'''\.storage\s*\.from\(\s*["']([\w.-]+)["']''')
    scan(f,'Supabase usage',r'\bsupabase(?:Admin)?\s*\.\s*(auth|from|rpc|storage|channel|functions)\b')
for folder in ('drizzle/migrations','deploy','server/email'):
    for p in sorted((root/folder).glob('*.sql')):
        f=str(p.relative_to(root))
        add('SQL file',p.name,f)
        for k in ('table','function','view','trigger','extension','policy','index','sequence'):
            scan(f,'SQL '+k,r'\bcreate\s+(?:or\s+replace\s+|unique\s+|constraint\s+|materialized\s+)?'+k+r'\s+(?:if\s+not\s+exists\s+)?("[^"\n]+"|[\w.]+)')
wave='scripts/nango/staging-wave.json'
for n in json.loads((root/wave).read_text())['providers'].split():add('Nango configuration',n,wave,2)
for n in ['catalogue','ledger','cloud','ai','monitor']:add('FinOps flag','finops_'+n,'deploy/finops.sql',4,**{'Feature flag':'finops_'+n})
for n,f in [('Sera','server/voice.mjs'),('Speak','src/lib/speech.functions.ts'),('FOCUS Parquet','src/lib/finops-focus.ts'),('Mail delivery','server/email/drain.mjs'),('Connector worker','deploy/connector-worker.sh'),('Live and ready','server/start.mjs')]:add('Runtime',n,f)
fields='Feature ID|Module|Feature name|User type|Subscription plan|GCP staging behaviour|API dependency|Database dependency|Storage dependency|AI dependency|Background job dependency|Feature flag|AWS implementation status|AWS test result|Evidence|Outstanding issue'.split('|')
assert len({r['Feature ID'] for r in rows.values()})==len(rows)
with (out/'candidates.csv').open('w',newline='') as h:
    w=csv.DictWriter(h,fields,restval='Unknown',lineterminator='\n')
    w.writeheader()
    for k,r in sorted(rows.items()):
        r['Evidence']=' | '.join(dict.fromkeys(r['Evidence']))
        w.writerow(r)
print(Counter(k for k,n in rows),len(rows),sha)
