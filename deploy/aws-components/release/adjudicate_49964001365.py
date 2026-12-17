"""Release-specific assessment only. No IAM, secret, image or publishing operations."""
from collections import Counter
from datetime import datetime, timezone, timedelta
from pathlib import Path
import hashlib, sys, zipfile, subprocess
from protected_transfer import subjects, REPO, REF, WORKFLOW
from oci_export import parse, raw, NAMES

ROOT = Path(__file__).resolve().parents[1]/'security'
RECORD = ROOT/'retained-49964001365.json'
VEX = ROOT/'final-49964001365.vex.json'
BUILD = '410165eb49d3cfde202f6b346ebb5c291d44e9a5'
SIGNER = '9461b2745a9b25258f3642d929ae361f180e1c4a'
EVIDENCE = '688192993f3c09e8e0acf184306a5b1959bc52ccf6d898cf3157a78ab5ecf42d'
PIN = '7814772a24884fcfeff9bc696e15fbb4521354dead24f98f6e7eb6f67e9a2d92'
VEX_PIN = '6467a1ad7d5c89f609635f22c464098cd7b9221a96bc74cf009bd28c48be979c'
NS = 'https://openvex.dev/ns/v0.2.0'
AUTH = ('CVE-2026-32286','github.com/jackc/pgproto3/v2','v2.3.3','HIGH')
FORK = './internal/forks/godotenv'

def check(ok,reason):
    if not ok:
        raise ValueError(reason)

def digest(data):
    return hashlib.sha256(data).hexdigest()

def signed(path,workflow,commit,kind,*extra):
    return parse(subprocess.check_output(['gh','attestation','verify',str(path),
        '--repo',REPO,'--signer-workflow',workflow,'--source-ref',REF,
        '--source-digest',commit,'--deny-self-hosted-runners','--predicate-type',kind,
        '--format','json',*extra]))

def scope(statement,vex,record):
    check(statement['predicateType']==NS and raw(statement['predicate'])==raw(vex),'VEX predicate')
    subject,=statement['subject']
    check(subject['digest']=={'sha256':PIN},'VEX subject')
    check(len(vex['statements'])==3,'decision count')
    for item,(image,code,status) in zip(vex['statements'],[
        ('auth',AUTH[0],'fixed'),('rest','HSEC-2026-0006','not_affected'),
        ('rest','HSEC-2023-0007','not_affected')]):
        product,=item['products']
        target=record['images'][image]['manifest']
        check(item['vulnerability']['name']==code and item['status']==status and
              product['@id']=='urn:'+target and product['hashes']=={'sha-256':target[7:]},'VEX scope')

def inventory(report):
    packages,issues=Counter(),Counter()
    for row in report['Results']:
        for p in row['Packages']:
            version=p.get('Version')
            if p.get('Release'):
                version+='-'+p['Release']
            packages[(row['Type'],p['Name'],version,p.get('Epoch'))]+=1
        for v in row.get('Vulnerabilities',[]):
            check(v['Severity'] in ('LOW','MEDIUM','HIGH','CRITICAL'),'unknown severity')
            issues[(v['VulnerabilityID'],v['PkgName'],v['InstalledVersion'],v['Severity'])]+=1
    check(packages,'empty inventory')
    return packages,issues

FRESH='858c991e33a950943727dd832c81ee1b85e145fcc9232633cc6159da32bd9859'
def compare(name,original,current):
    old,known=inventory(original)
    new,hits=inventory(current)
    missing=Counter({('gobinary',FORK,None,None):1}) if name=='auth' else Counter()
    check(old==new+missing,name+' package drift')
    check(known==hits,name+' changed advisory inventory')
    blockers=Counter({k:v for k,v in hits.items() if k[3] in ('HIGH','CRITICAL')})
    check(blockers==(Counter({AUTH:1}) if name=='auth' else Counter()),name+' unapproved finding')
    return dict(builderPackages=sum(old.values()),reimportPackages=sum(new.values()),
                findings=[list(k) for k in sorted(hits.elements())])

def supplemental(modules,fork,supplement):
    lines=modules.decode().splitlines()
    check(sum(line.split()==['dep','github.com/joho/godotenv','v1.5.1'] and
          lines[i+1].split()==['=>',FORK,'(devel)'] for i,line in enumerate(lines))==1,'fork binding')
    prefix='auth-0725a1d90cd9fbbb2a26f3baf18afd400a436f66/internal/forks/godotenv/'
    check(fork[prefix+'godotenv.go']=='1f71fe740cd6c976e9a151bb4fef1fc624d7e6b603c5b3ba193f834115d017ff'
          and fork[prefix+'parser.go']=='23c622051f713cd94fa474d26460165c78697419db8c83512d647c16648493de'
          and supplement=={'results':[{}, {}, {}]},'fork review')

def hackage(baseline,queries,now):
    check(len(baseline)==261 and [q for q,r in baseline]==queries['queries'],'Hackage subjects')
    check([r for q,r in baseline]==now['results'],'Hackage changed or incomplete')
    hits=[(q['package']['name'],q['version'],v['id']) for q,r in baseline for v in r.get('vulns',[])]
    check(sorted(hits)==[('Cabal','3.14.2.0','HSEC-2026-0006'),('base','4.18.3.0','HSEC-2023-0007')],'Hackage scope')
    return hits

def freshness(meta,now):
    updated,downloaded,expires=[datetime.fromisoformat(meta[k].replace('Z','+00:00'))
                                for k in ('UpdatedAt','DownloadedAt','NextUpdate')]
    check(updated<=downloaded<=now<expires<=updated+timedelta(days=1),'stale or invalid database')
    return expires.isoformat()

def assess(evidence,refresh,record):
    check(digest(evidence.read_bytes())==EVIDENCE and digest(refresh.read_bytes())==FRESH,'raw input integrity')
    with zipfile.ZipFile(evidence) as source,zipfile.ZipFile(refresh) as recent:
        def read(n): return source.read('_temp/mk-evidence/'+n)
        def get(n): return parse(recent.read(n+'.json'))
        check(sorted(record['images'])==NAMES,'image set')
        check(sorted(recent.namelist())==sorted([n+'.raw' for n in NAMES]+
              [n+'.json' for n in ('current','queries','metadata','fork','supplement')]),'refresh members')
        expires=freshness(get('metadata'),datetime.now(timezone.utc))
        supplemental(read('auth-modules.txt'),get('fork'),get('supplement'))
        cases=hackage(parse(read('rest-runtime/current-osv.json')),get('queries'),get('current'))
        images={}
        for name,row in record['images'].items():
            scan=read(name+'.json')
            cdx=read(name+'.cdx.json')
            check(row['scan']=='sha256:'+digest(scan) and row['sbom']=='sha256:'+digest(cdx),'scan binding')
            if name=='auth':
                check(sum(c.get('name')==FORK for c in parse(cdx)['components'])==1,'fork SBOM')
            images[name]=dict(compare(name,parse(scan),parse(recent.read(name+'.raw'))),manifest=row['manifest'])
        return dict(release='49964001365',revision=BUILD,recordSHA256=PIN,vexSHA256=VEX_PIN,
                    builderEvidenceSHA256=EVIDENCE,refreshSHA256=FRESH,validBeforeUTC=expires,
                    images=images,hackage=cases,rawScannerGate='failure',technicalDisposition='matched',
                    forkCoverage='supplemental source and advisory checks only',
                    publishAuthorized=False,deployAuthorized=False)

def main():
    check(digest(RECORD.read_bytes())==PIN and digest(VEX.read_bytes())==VEX_PIN,'policy input')
    r=parse(RECORD.read_bytes())
    b=subjects(signed('build-record.json',WORKFLOW,BUILD,'https://slsa.dev/provenance/v1',
               '--bundle','builder.sigstore.json'),Path('build-record.json').read_bytes(),
               BUILD,'49964001365','1',r['zip'],EVIDENCE)
    check(b=={k:v for k,v in r.items() if k not in ('artifact','zip')},'record mismatch')
    result,=signed(RECORD,REPO+'/.github/workflows/aws-disposition-49964001365.yml',SIGNER,NS)
    scope(result['verificationResult']['statement'],parse(VEX.read_bytes()),r)
    decision=assess(Path('evidence.zip'),Path('refresh.zip'),r)
    with open('decision.json','xb') as f:
        f.write(raw(decision))
    print('Matched three scoped decisions. Raw gate still failed. No publishing or deployment.')

if __name__=='__main__':
    main()
