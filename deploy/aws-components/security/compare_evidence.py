"""Offline only. Exit 0 indicates comparable technical evidence, never release clearance.
Arguments: original ZIP, new ZIP, new ZIP sha256:..., new revision. Verify GitHub origin separately.
"""
import json, re, sys, zipfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'release'))
from review_archive import audit
from oci_export import hashbytes, raw, parse, require, NAMES, SHA

PIN='sha256:7d02f67b73a804c665803cc96bab7127f50cc7621c7ace5ab2d03887b065f226'
BASE='83bc7301e66e81f69c432e7eb3469c6651b46369'
PROOFS="""auth-binary.sha256 auth-launch.txt auth-modules.txt auth-source-hashes.txt
backport.go original.go control.asm decoder.asm expected reproduced symbol.txt tests.txt
rest-executables.cdx.json rest-launch.txt rest-version.txt rest-runtime/cabal.cdx.json
rest-runtime/current-osv.json rest-runtime/graph-osv.json rest-runtime/reachability.txt
rest-runtime/references.txt rest-runtime/symbols.txt rest-runtime/updated.sha256""".split()

def snapshot(path,digest,revision):
    require(path.stat().st_size<128000000 and SHA.fullmatch(digest) and re.fullmatch('[0-9a-f]{40}',revision))
    report=audit(path,digest,revision)
    proofs={}
    findings={}
    packages={}
    complete={}
    with zipfile.ZipFile(path) as z:
        def read(name):
            entry=z.getinfo('_temp/mk-evidence/'+name)
            require(0<entry.file_size<64000000 or (name=='reproduced' and entry.file_size==0))
            return z.read(entry)
        for name in PROOFS:
            data=read(name)
            if name=='tests.txt':
                # Go test durations vary. No names or outcomes are ignored.
                data=re.sub(rb'(?<=[ (\t])[0-9]+\.[0-9]+s(?=\)|\n)',b'DURATION',data)
            proofs[name]=hashbytes(data)
        for n in NAMES+['rest-runtime/linked']:
            scan=parse(read(n+'.json'))
            require(scan['SchemaVersion']==2 and scan['Results'])
            pkg=[]
            rows=[]
            allrows=[]
            for group in scan['Results']:
                for p in group.get('Packages',[]):
                    pkg.append(raw([group['Type'],p['Name'],p.get('Version'),p.get('Release'),p.get('Arch'),p.get('FilePath'),p.get('ID')]))
                for v in group.get('Vulnerabilities',[]):
                    allrows.append(raw(v))
                    rows.append([group['Type'],v['VulnerabilityID'],v['PkgName'],v.get('PkgID'),v.get('PkgPath'),v['InstalledVersion'],v.get('FixedVersion'),v['Severity'],v.get('Status')])
            require(pkg)
            packages[n]=hashbytes(b'\n'.join(sorted(pkg)))
            findings[n]=sorted(rows,key=raw)
            complete[n]=hashbytes(b'\n'.join(sorted(allrows)))
    return dict(proofs=proofs,packages=packages,findings=findings,fullFindingHashes=complete,
                graph=report['hackage'],images=report['images'],revision=revision,zip=digest)

def compare(original,current,digest,revision):
    prior=snapshot(original,PIN,BASE)
    record=parse(Path(__file__).with_name('retained-49957828977.json').read_bytes())
    require(record['images']==prior['images'] and record['revision']==BASE and record['run']=='49957828977')
    latest=snapshot(current,digest,revision)
    changes={k:sorted(n for n in prior[k] if prior[k][n]!=latest[k][n])
             for k in ('proofs','packages','findings','fullFindingHashes','graph')}
    return dict(comparable=not any(changes.values()),differences=changes,
                changedManifests=[n for n in NAMES if latest['images'][n]['manifest']!=prior['images'][n]['manifest']],
                previous=prior,current=latest,inheritedDispositions=[],securityApproved=False,publishAuthorized=False,
                required='Review all current findings and verify retained layers, executable hashes and provenance independently.')

if __name__=='__main__':
    try:
        old,new,digest,revision=sys.argv[1:]
        require(digest!=PIN and revision!=BASE)
        result=compare(Path(old),Path(new),digest,revision)
    except Exception:
        sys.exit('STOPPED. Missing or invalid evidence. No disposition or authority.')
    print(json.dumps(result,indent=2))
    sys.exit(0 if result['comparable'] else 1)
