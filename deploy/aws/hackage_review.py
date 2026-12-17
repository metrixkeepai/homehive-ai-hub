"""Supplement a static PostgREST SBOM with observed GHC unit IDs. Never assert completeness."""
import hashlib,json,re,subprocess,sys,urllib.request
from pathlib import Path

exe,out=map(Path,sys.argv[1:])
sha=hashlib.sha256(exe.read_bytes()).hexdigest()
if sha!='e62299f98f67938f754291340b2fc07b69685546e6017b455ef3e776daef45ee':sys.exit('Unknown PostgREST binary')
elf=subprocess.check_output(['readelf','-hd',str(exe)],text=True)
(out/'rest-elf.txt').write_text(elf)
if '(NEEDED)' in elf:sys.exit('Unexpected dynamic dependencies')
ids=set()
for line in subprocess.check_output(['strings','-a',str(exe)]).splitlines():
    m=re.match(rb'^([A-Za-z][A-Za-z0-9-]{0,100}?)-([0-9]+(?:\.[0-9]+){1,5})(?:-[A-Za-z0-9]{8,40})?(?::[A-Z]|$)',line)
    if m:ids.add(tuple(s.decode() for s in m.groups()))
items=sorted(ids)
if not items:sys.exit('No Haskell component evidence')
print('Observed Haskell version markers',len(items))
bom={'bomFormat':'CycloneDX','specVersion':'1.5','version':1,
     'metadata':{'component':{'type':'application','name':'postgrest','version':'14.18','hashes':[{'alg':'SHA-256','content':sha}]}},
     'components':[{'type':'library','name':n,'version':v,'purl':f'pkg:hackage/{n}@{v}'} for n,v in items],
     'compositions':[{'aggregate':'incomplete'}]}
(out/'rest-ghc.cdx.json').write_text(json.dumps(bom))
queries=[dict(package=dict(ecosystem='Hackage',name=n),version=v) for n,v in items]
req=urllib.request.Request('https://api.osv.dev/v1/querybatch',data=json.dumps(dict(queries=queries)).encode(),headers={'Content-Type':'application/json'})
with urllib.request.urlopen(req,timeout=25) as response:results=json.load(response)['results']
if len(results)!=len(items):sys.exit('Incomplete response')
(out/'rest-osv.json').write_text(json.dumps(dict(queries=queries,results=results)))
blocked=False
for (name,v),row in zip(items,results):
    print('Hackage',name,v,[x['id'] for x in row.get('vulns',[])])
    if row.get('vulns') or row.get('next_page_token'):blocked=True
if blocked:sys.exit('PostgREST advisory review required')
