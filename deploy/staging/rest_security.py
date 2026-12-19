"""Evaluate the replacement REST runtime, independently of the old manifest's clearance."""
import json,sys,urllib.request
from pathlib import Path
from registry import HERE,sha,need
sys.path.insert(0,str(HERE.parent/'aws-components/release'))
from release_manifest import locked_graph
BINARY='48ad171a84e1b63cd5e85534128e5bd26604be355808ff932f4d106c8f01fcf4'
LINKED='c0ac1fdc321c74bc88bf5e5989bd626e2d6aa981743a9f8907eae4f30b203817'
def main():
    need(sha(Path('postgrest-linux-amd64').read_bytes())==BINARY,'different executable')
    need(sha(Path('proof/linked.cdx.json').read_bytes())==LINKED,'unreviewed libraries')
    data=json.loads(Path('proof/cabal.cdx.json').read_bytes())
    pairs=sorted((c['name'],c['version']) for c in data['components'])
    need(pairs==sorted(locked_graph()),'Hackage lock')
    old=json.loads(Path('proof/graph-osv.json').read_bytes())
    queries=[dict(package=dict(ecosystem='Hackage',name=n),version=v) for n,v in pairs]
    need([q for q,_ in old]==queries,'Hackage baseline')
    results=[]
    for pos in range(0,len(queries),100):
        batch=queries[pos:pos+100]
        req=urllib.request.Request('https://api.osv.dev/v1/querybatch',json.dumps({'queries':batch}).encode(),{'Content-Type':'application/json'})
        with urllib.request.urlopen(req,timeout=40) as res:rows=json.load(res)['results']
        need(len(rows)==len(batch),'OSV coverage')
        results.extend(rows)
    need(results==[v for _,v in old],'OSV changed since builder review')
    hits=[]
    for (name,version),row in zip(pairs,results):
        need(not row.get('next_page_token') and 'error' not in row,'incomplete OSV')
        hits.extend((name,version,v['id']) for v in row.get('vulns',[]))
    need(sorted(hits)==[('Cabal','3.14.2.0','HSEC-2026-0006'),('base','4.18.3.0','HSEC-2023-0007')],'advisory drift')
    print('Requires explicit approval of prior reachability findings for unchanged executable:',hits)
    report=json.loads(Path('proof/final.json').read_bytes())
    need(report['Metadata']['ImageID']==Path('proof/rest-id.txt').read_text().strip(),'scan image drift')
    packs={p['Name'] for r in report['Results'] for p in r.get('Packages',[])}
    need({'libssl3t64','libsasl2-2','libc6'}<=packs,'scanner coverage')
    need(all(v['Severity'] in ('MEDIUM','LOW') for r in report['Results'] for v in r.get('Vulnerabilities',[])),'blocking final image finding')
    print('Verified final scan, 261 locked packages and 26 runtime objects')
if __name__=='__main__':main()
