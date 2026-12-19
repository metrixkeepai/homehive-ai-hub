"""MatrixKeep staging evidence collector. No credentials, writes to AWS or automatic certification."""
import argparse
import csv
import hashlib
import http.client
import json
import os
import re
import ssl
import time
import wave
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

HOST = 'aws-staging.matrixkeep.com'
SOURCE = Path(__file__).resolve().parents[2] / 'aws'
PIN = 'd3e36c72bc1e826785d4199bbe40364ed7f4833e9ab6240788cff477c8c96426'
FIELDS = ['ID','Source','Promotion','GCP evidence','AWS reference','Case','Status',
          'Live evidence','Blocker','Defect','Remediation','Retest']
CAPTURE = 'MK-2cf2756a7a80'
SERA = 'MK-e713afe7da5f'
LANGUAGES = {'en','ml','hi','ta','ar','fr','de','es'}
AUDIO = {CAPTURE: LANGUAGES | {'mixed','quota','silence'},
         SERA: {'realtime-'+lang for lang in LANGUAGES} | {'interrupt'}}
EDITIONS = {'individual','business','enterprise'}
CAPTURE_CHECKS = {'language','transcript','english_meaning','extraction','asset_reload',
                  'document_reload','passport','tenant_denial','quota_delta','retry_once'}
REALTIME_CHECKS = {'audible_reply','context','tenant_denial','quota_delta','session_closed'}
NEGATIVE_CHECKS = {'quota': {'denied','no_charge','no_record'},
                   'silence': {'no_record','no_fabrication','valid_retry'},
                   'interrupt': {'stopped','reconnected','session_closed'}}
CONTEXT = dict(account='093466102726', region='eu-west-2', host=HOST)


def require(value, message):
    if not value:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def inventory(root):
    base = json.loads((root/'baseline.json').read_text())
    with (root/'parity.csv').open(newline='') as f:
        rows = list(csv.DictReader(f))
    keys = ('Feature ID','Feature name','Evidence','Source SHA256','Review targets')
    signature = sorted([r[k] for k in keys] for r in rows)
    require(sha(json.dumps(signature,separators=(',',':')).encode()) == PIN,
            'Reconcile source inventory changes before accepting results')
    require(base['source']=='c549a2f0bc2030fd2af166a150dc56aaf5ccdce9' and
            base['promotion']=='0328b3783dc6d57e36b4823adc367cf124b38737','Reconcile baseline')
    records = {}
    for r in rows:
        key = r['Feature ID']
        records[key] = dict(zip(FIELDS,[key,base['source'],base['promotion'],r['Evidence'],
            'deploy/aws/overlay.py + '+r['Feature name'],r['Review targets']+' / '+r['Feature name'],
            'BLOCKED','','No reviewed live evidence','','','']))
    require(len(records)==len(rows)==763, 'Duplicate or missing cases')
    return records


def ready():
    # Direct HTTPS only. Never follow redirects or persist headers, cookies or bodies.
    ctx = ssl.create_default_context()
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    client = http.client.HTTPSConnection(HOST, timeout=10, context=ctx)
    start = time.monotonic()
    try:
        client.connect()
        certificate = sha(client.sock.getpeercert(binary_form=True))
        client.request('GET','/health/ready',headers={'Cache-Control':'no-store'})
        response = client.getresponse()
        body = response.read(65537)
        require(response.status==200 and 0<len(body)<=65536 and
                b'<html' not in body.lower() and b'<!doctype' not in body.lower(),
                'Unexpected readiness response')
        return dict(CONTEXT, utc=datetime.now(timezone.utc).isoformat(),
                    milliseconds=round(1000*(time.monotonic()-start)),
                    status=200, certificate=certificate, response_sha256=sha(body))
    finally:
        client.close()


def unique(items):
    require(len(items)==len(dict(items)), 'Duplicate JSON key')
    return dict(items)


def read_json(file):
    require(file.is_file() and not file.is_symlink() and file.stat().st_size<65536,
            'Invalid receipt')
    return json.loads(file.read_bytes(),object_pairs_hook=unique)


def instant(s):
    require(re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ',s),'Use UTC seconds')
    return datetime.fromisoformat(s[:-1]+'+00:00')


def checked_file(folder, digest):
    require(re.fullmatch('[a-f0-9]{64}',digest),'Expected SHA-256')
    p=folder/digest
    require(p.is_file() and not p.is_symlink() and p.stat().st_size>0,'Missing evidence')
    h=hashlib.sha256()
    with p.open('rb') as f:
        for block in iter(lambda:f.read(65536),b''):
            h.update(block)
    require(h.hexdigest()==digest,'Evidence changed')
    return digest


def validate_clip(file, silent):
    """Check PCM framing and basic signal. Human review still verifies the speech."""
    with wave.open(str(file),'rb') as wav:
        rate=wav.getframerate()
        require(wav.getsampwidth()==2 and rate>=8000 and wav.getnchannels() in (1,2)
                and rate<=wav.getnframes()<=120*rate and rate<=96000,'Invalid PCM clip')
        pcm=wav.readframes(wav.getnframes())
        require(len(pcm)==2*wav.getnframes()*wav.getnchannels(),'Truncated PCM clip')
        if not silent:
            require(len(set(pcm[1::2]))>=3,'No usable speech signal')


def check_sessions(result, artifacts, seen):
    """Bind each required session to recorded input and independent evidence."""
    key=result['id']
    sessions=result.get('sessions')
    require(isinstance(sessions,dict) and set(sessions)==AUDIO[key],'Incomplete session evidence')
    for task,editions in sessions.items():
        fields=NEGATIVE_CHECKS.get(task, CAPTURE_CHECKS if key==CAPTURE else REALTIME_CHECKS)
        require(isinstance(editions,dict) and set(editions)==EDITIONS,'Missing edition coverage')
        for edition,record in editions.items():
            require(record['clip']==result['audio'][task],'Session references another clip')
            checks=record['checks']
            require(isinstance(checks,dict) and set(checks)==fields and
                    all(v is True for v in checks.values()), 'Unverified session assertion')
            if task not in NEGATIVE_CHECKS:
                require(record['provider'] in ('openai','bedrock-openai'),'Unexpected provider')
            proof=checked_file(artifacts,record['proof'])
            require(proof not in seen,'Duplicate session evidence')
            seen.add(proof)


def apply_receipts(rows, run):
    # Protected QA runner supplies a reviewed release manifest and sanitized evidence.
    release=read_json(run/'release.json')
    require(all(release.get(k)==v for k,v in CONTEXT.items()),'Wrong environment')
    require(re.fullmatch('[0-9a-f]{40}',release['commit']),'Unpinned source')
    require(release['source']==next(iter(rows.values()))['Source'],'Baseline mismatch')
    require(set(release['images'])==set('auth connector files gateway mail migrate rest storage tick web'.split())
            and all(re.fullmatch('sha256:[a-f0-9]{64}',s) for s in release['images'].values()),
            'Ten pinned images required')
    artifacts=run/'evidence'
    checked_file(artifacts,release['baseline_review'])
    deployment=instant(release['deployed'])
    now=datetime.now(timezone.utc)
    require(deployment<=now,'Deployment in future')
    binding=sha((run/'release.json').read_bytes())
    seen={release['baseline_review']}
    receipts=run/'cases'
    require(receipts.is_dir(),'Missing cases directory')
    for path in receipts.iterdir():
        key=path.stem
        require(path.name==key+'.json' and key in rows,'Unexpected receipt')
        result=read_json(path)
        require(result['release']==binding and result['id']==key,'Wrong deployment or case')
        require(deployment<=instant(result['utc'])<=now,'Stale or future evidence')
        status=result['status']
        require(status in ('PASS','FAIL','BLOCKED','N/A'),'Invalid outcome')
        evidence=checked_file(artifacts,result['proof'])
        require(evidence not in seen,'Duplicate case evidence')
        seen.add(evidence)
        require(key not in AUDIO or status!='N/A','Mandatory audio requires live evidence')
        row=rows[key]
        row.update(Status=status,Blocker='')
        row['Live evidence']='sha256:'+sha(path.read_bytes()) if status in ('PASS','FAIL') else ''
        if status=='PASS':
            require(result['expected'] is True and result['observed'] is True,
                    'Assertions did not pass')
            if key in AUDIO:
                clips=result['audio']
                require(set(clips)==AUDIO[key], 'Audio checklist incomplete')
                for task,digest in clips.items():
                    require(checked_file(artifacts,digest) not in seen,'Duplicate clip evidence')
                    validate_clip(artifacts/digest,task=='silence')
                    seen.add(digest)
                check_sessions(result,artifacts,seen)
            if 'retest' in result:
                for k in ('Defect','Remediation','Retest'):
                    row[k]=checked_file(artifacts,result['retest'][k])
        elif status=='FAIL':
            row['Defect']=evidence
        else:
            row['Blocker']=checked_file(artifacts,result['reason'])
            if status=='N/A':
                require(checked_file(artifacts,result['owner_review'])!=row['Blocker'],
                        'Applicability needs independent review')
    return binding


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('output',type=Path)
    parser.add_argument('--run',type=Path)
    args=parser.parse_args()
    os.umask(0o077)
    rows=inventory(SOURCE)
    summary={'decision':'REVIEW REQUIRED','live':False}
    if args.run:
        summary['release']=apply_receipts(rows,args.run)
        summary['readiness']=ready()
        summary['live']=True
    counts=Counter(r['Status'] for r in rows.values())
    if counts['FAIL'] or counts['BLOCKED']:
        summary['decision']='NO-GO'
    args.output.mkdir(mode=0o700)
    with (args.output/'matrix.csv').open('x',newline='') as f:
        writer=csv.DictWriter(f,fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows.values())
    summary['counts']=dict(counts)
    summary['matrix_sha256']=sha((args.output/'matrix.csv').read_bytes())
    (args.output/'summary.json').write_text(json.dumps(summary,indent=2))
    print(json.dumps(summary))
    return 2 if summary['decision']=='NO-GO' else 0


if __name__=='__main__':
    raise SystemExit(main())
