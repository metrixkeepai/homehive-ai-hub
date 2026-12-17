"""Verify the signed, encrypted transport in a clean runner. No decryption or cloud access."""
from pathlib import Path
import sys, os, zipfile, hashlib, json, subprocess, tempfile, re
from oci_export import NAMES, require, parse, stream_hash

REPO='metrixkeepai/homehive-ai-hub'
WORKFLOW=REPO+'/.github/workflows/aws-staging-validate.yml'
REF='refs/heads/feature/aws-staging-native'
PIN='75a77bc42efe8839128b2602ecd56695bc07078d92952c8e96a56747162aa153'

def subjects(verified, record_bytes, revision, run, attempt, encrypted, evidence):
    m=parse(record_bytes)
    require(m['run']==run and m['revision']==revision and m['attempt']==attempt)
    require(m['ownerPublicKeySHA256']==PIN and m['repository']==REPO)
    require(m['approved'] is False and m['published'] is False and sorted(m['images'])==NAMES)
    require(m['scanStep'] in ('success','failure'))
    expected={'build-record.json':hashlib.sha256(record_bytes).hexdigest(),
              'matrixkeep.sealed':m['sealed'],'review.tar':m['tar'].removeprefix('sha256:'),
              'encrypted.zip':encrypted.removeprefix('sha256:'),'evidence.zip':evidence.removeprefix('sha256:')}
    for name,row in m['images'].items():
        require(all(re.fullmatch('sha256:[0-9a-f]{64}',row[k]) for k in ('manifest','config','scan','sbom')))
        expected['mk-aws-stg/'+name]=row['manifest'][7:]
    require(all(re.fullmatch('[0-9a-f]{64}',v) for v in expected.values()))
    result,=verified
    statement=result['verificationResult']['statement']
    require(statement['predicateType']=='https://slsa.dev/provenance/v1')
    actual=statement['subject']
    require(len(actual)==len(expected) and {x['name']:x['digest'] for x in actual}==
            {k:{'sha256':v} for k,v in expected.items()})
    return m

def sealed(path, digest, inner):
    with path.open('rb') as f:
        require(stream_hash(f)==digest)
        f.seek(0)
        with zipfile.ZipFile(f) as archive:
            item,=archive.infolist()
            require(item.filename=='matrixkeep.sealed' and 454<item.file_size<16*1024**3)
            with archive.open(item) as src:
                header=src.read(42)
                require(header==b'MK-OCI-v1\0'+bytes.fromhex(PIN))
                h=hashlib.sha256(header)
                for chunk in iter(lambda:src.read(1024**2),b''):
                    h.update(chunk)
                require(h.hexdigest()==inner)

def verify(where,sha,run,attempt):
    require(re.fullmatch('[0-9a-f]{40}',sha) and all(re.fullmatch('[1-9][0-9]*',n) for n in (run,attempt)))
    def api(endpoint):
        return parse(subprocess.check_output(['gh','api','repos/'+REPO+'/actions/runs/'+run+endpoint]))
    origin=api('')
    require(origin['head_sha']==sha and origin['head_branch']==REF[11:] and origin['event']=='push'
            and origin['path']==WORKFLOW[len(REPO)+1:] and origin['repository']['id']==1414320559
            and str(origin['run_attempt'])==attempt and origin['status']=='completed')
    jobs=api('/jobs')['jobs']
    require(all(len([j for j in jobs if j['name']==name and j['conclusion']=='success'])==1
                for name in ('auth','validate','builder-provenance')))
    rows=api('/artifacts')['artifacts']
    def acquire(name,output=None):
        row,=[a for a in rows if a['name']==name]
        require(not row['expired'] and row['workflow_run']['id']==int(run) and row['workflow_run']['head_sha']==sha)
        require(type(row['id']) is int and re.fullmatch('sha256:[0-9a-f]{64}',row['digest']))
        if output:
            require(0<row['size_in_bytes']<(16*1024**3 if output=='encrypted.zip' else (128 if output=='scans.zip' else 16)*1024**2))
            with (where/output).open('xb') as fd:
                subprocess.run(['gh','api','repos/'+REPO+'/actions/artifacts/'+str(row['id'])+'/zip'],stdout=fd,check=True)
            with (where/output).open('rb') as fd:require(stream_hash(fd)==row['digest'])
        return row
    suffix=sha+'-'+attempt
    proof=acquire('builder-proof-'+suffix,'proof.zip')
    evidence=acquire('candidate-evidence-'+sha)
    with zipfile.ZipFile(where/'proof.zip') as z:
        require(sorted(z.namelist())==['build-record.json','builder.sigstore.json','checksums.txt'])
        for name in ('build-record.json','builder.sigstore.json'):
            require(z.getinfo(name).file_size<4*1024**2)
            (where/name).write_bytes(z.read(name))
    checked=parse(subprocess.check_output(['gh','attestation','verify',str(where/'build-record.json'),
        '--bundle',str(where/'builder.sigstore.json'),'--repo',REPO,'--signer-workflow',WORKFLOW,
        '--source-ref',REF,'--source-digest',sha,'--deny-self-hosted-runners',
        '--predicate-type','https://slsa.dev/provenance/v1','--format','json']))
    encrypted=acquire('sealed-oci-'+suffix)
    m=subjects(checked,(where/'build-record.json').read_bytes(),sha,run,attempt,encrypted['digest'],evidence['digest'])
    require(acquire('sealed-oci-'+suffix,'encrypted.zip')['id']==encrypted['id'])
    # Prove byte-for-byte equality with the build job's independent scan artifact.
    require(acquire('candidate-evidence-'+sha,'scans.zip')['id']==evidence['id'])
    with zipfile.ZipFile(where/'scans.zip') as z:
        require(z.read('_temp/mk-evidence/build-record.json')==(where/'build-record.json').read_bytes())
    from review_archive import audit
    audited=audit(where/'scans.zip',evidence['digest'],sha)
    require(audited['images']==m['images'])
    require(m['verifiedBinaries']=={'auth':'097296f00038c5c48e3e8b38f59cec3680c28fdf5f6dab359d8d96992938791e',
          'rest':'48ad171a84e1b63cd5e85534128e5bd26604be355808ff932f4d106c8f01fcf4'})
    sealed(where/'encrypted.zip',encrypted['digest'],m['sealed'])
    return dict(run=run,revision=sha,attempt=attempt,verifiedSubjects=15,encryptedArtifact=encrypted['id'],
                encryptedDigest=encrypted['digest'],proofArtifact=proof['id'],originalConclusion=origin['conclusion'],
                scan=m['scanStep'],decrypted=False,approved=False,published=False)

if __name__=='__main__':
    os.umask(0o077)
    try:
        with tempfile.TemporaryDirectory() as d:
            receipt=verify(Path(d),*sys.argv[1:])
        print(json.dumps(receipt,sort_keys=True))
    except Exception:
        sys.exit('STOP. Protected transfer incomplete. No decryption or publication.')
