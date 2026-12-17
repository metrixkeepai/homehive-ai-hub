"""Requery all packages against OSV. A past or current match requires disposition."""
import json,sys,urllib.request
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'release'))
from release_manifest import locked_graph,parse,require

folder=Path(sys.argv[1])
sbom=parse((folder/'cabal.cdx.json').read_bytes())
pairs=sorted((c['name'],c['version']) for c in sbom['components'])
require(pairs==sorted(locked_graph()),'Frozen package set mismatch')
old=parse((folder/'graph-osv.json').read_bytes())
queries=[dict(package=dict(ecosystem='Hackage',name=n),version=v) for n,v in pairs]
require([q for q,_ in old]==queries,'Historic query mismatch')
rows=[]
for i in range(0,len(pairs),100):
    chunk=queries[i:i+100]
    request=urllib.request.Request('https://api.osv.dev/v1/querybatch',
        json.dumps(dict(queries=chunk)).encode(),headers={'Content-Type':'application/json'})
    with urllib.request.urlopen(request,timeout=40) as response:
        data=parse(response.read())
    require(len(data['results'])==len(chunk),'Incomplete advisory response')
    rows.extend(zip(chunk,data['results']))
(folder/'current-osv.json').write_text(json.dumps(rows))
blocked=False
for label,table in [('build',old),('current',rows)]:
    for q,r in table:
        require(isinstance(r,dict) and 'error' not in r and not r.get('next_page_token'),'Incomplete coverage')
        for item in r.get('vulns',[]):
            print(label,q['package']['name'],q['version'],item['id'])
            blocked=True
if blocked:sys.exit('Release blocked by Hackage advisory review')
