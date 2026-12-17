"""Offline audit of the retained candidate ZIP. Produces evidence, never approval."""
import collections, json, sys, zipfile
from pathlib import Path
from oci_export import NAMES, parse, hashbytes, require, SHA
from release_manifest import locked_graph

AUTH='097296f00038c5c48e3e8b38f59cec3680c28fdf5f6dab359d8d96992938791e'
SOURCE='0725a1d90cd9fbbb2a26f3baf18afd400a436f66'
PATCH='c9deb828e74f5bc7396df0861ee493026aa994dbc58796fd927342ffa6b4a853'

def audit(path,expected,revision):
    with path.open('rb') as f:
        require(hashbytes(f.read())==expected)
        f.seek(0)
        z=zipfile.ZipFile(f)
        require(len(z.namelist())==len(set(z.namelist())))
        def read(name):
            entry=z.getinfo('_temp/mk-evidence/'+name)
            require(entry.file_size<64000000)
            return z.read(entry)
        def doc(name):
            return parse(read(name+'.json'))
        review=doc('oci-index')
        require(review['revision']==revision and sorted(review['images'])==NAMES
                and review['published'] is False and review['reviewOnly'] is True)
        require(read('auth-binary.sha256').decode().split()==[AUTH,'/usr/local/bin/auth'])
        require(hashbytes(read('decoder.asm'))=='sha256:4f084f8b7f1d7975c38da13dc37895c1de08f114e8745664c8dd5f8ae8e88b4e')
        require(read('auth-source-hashes.txt').decode().splitlines()[1].split()[0]==PATCH)
        modules=read('auth-modules.txt').decode()
        require('auth-'+SOURCE[:12] in modules and 'github.com/supabase/auth\t(devel)' in modules
                and '=>\t./internal/forks/godotenv\t(devel)' in modules)
        review['zip']=expected
        review['securityApproved']=False
        review['sourceSupplement']={}
        for name,item in review['images'].items():
            require(SHA.fullmatch(item['manifest']))
            for field,ext in [('scan','.json'),('sbom','.cdx.json')]:
                require(hashbytes(read(name+ext))==item[field])
            scan=doc(name)
            cdx=doc(name+'.cdx')
            require(cdx['bomFormat']=='CycloneDX' and scan['SchemaVersion']==2)
            meta=scan['Metadata']
            require(meta['ImageID']==item['config'] and meta['DiffIDs'])
            props=cdx['metadata']['component']['properties']
            require([p['value'] for p in props if p['name']=='aquasecurity:trivy:ImageID']==[item['config']])
            require(sorted(p['value'] for p in props if p['name']=='aquasecurity:trivy:DiffID')==sorted(meta['DiffIDs']))
            gaps=[c['name'] for c in cdx['components'] if not c.get('version')]
            if name=='auth':
                require(sorted(gaps)==['./internal/forks/godotenv','github.com/supabase/auth','usr/local/bin/auth'])
                review['sourceSupplement']['auth']=dict(binarySHA256=AUTH,sourceCommit=SOURCE,
                  patchedDataRowSHA256=PATCH,unversioned=gaps,localReplace='./internal/forks/godotenv',
                  decision='Development build with local fork. No upstream version inferred.')
            else:
                require(not gaps)
            item['components']=len(cdx['components'])
            item['packages']=sum(len(x.get('Packages',[])) for x in scan['Results'])
            require(item['packages'] and item['components'])
            findings=[v for x in scan['Results'] for v in x.get('Vulnerabilities',[])]
            item['severity']=dict(collections.Counter(v['Severity'] for v in findings))
            item['blocking']=[[v['VulnerabilityID'],v['PkgName'],v['InstalledVersion'],v.get('FixedVersion')] for v in findings if v['Severity'] not in ('MEDIUM','LOW')]
        require(read('rest-runtime/rest-id.txt').decode().strip()==review['images']['rest']['config'])
        pairs=sorted(locked_graph())
        require(pairs==sorted((c['name'],c['version']) for c in doc('rest-runtime/cabal.cdx')['components']))
        review['hackage']={}
        for source in ['graph-osv','current-osv']:
            rows=doc('rest-runtime/'+source)
            require([q for q,r in rows]==[dict(package=dict(ecosystem='Hackage',name=n),version=v) for n,v in pairs])
            require(all('error' not in r and not r.get('next_page_token') for q,r in rows))
            review['hackage'][source]=[v['id'] for q,r in rows for v in r.get('vulns',[])]
        review['hackage']['count']=len(pairs)
        return review

if __name__=='__main__':
    print(json.dumps(audit(Path(sys.argv[1]),*sys.argv[2:]),indent=2))
