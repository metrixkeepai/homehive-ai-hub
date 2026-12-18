"""Offline handoff primitives only. No endpoint, filesystem key export or publishing authority."""
import hashlib, os, time, re, json
from threading import Lock
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa, padding
from seal import check, fingerprint, MAGIC, OAEP

RECORD='a601deb4f77c84bd7e88925f2504664d0f37b4685b05ff5f647b42d86a89c8ed'
ENV=30930926226
REF='refs/heads/feature/aws-staging-native'
FLOW='metrixkeepai/homehive-ai-hub/.github/workflows/aws-one-use-publisher.yml'
PUBLISH_FLOW='metrixkeepai/homehive-ai-hub/.github/workflows/aws-exact-publication-50335977929.yml'
# Deliberately empty until a reviewed publishing workflow and explicit approval.
APPROVED_PUBLISHERS={}  # (workflow SHA, run) to independent reviewer ID

def binding(record,sha,run,flow=FLOW):
    check(flow in (FLOW,PUBLISH_FLOW))
    check(hashlib.sha256(record).hexdigest()==RECORD)
    check(re.fullmatch('[0-9a-f]{40}',sha) and re.fullmatch('[1-9][0-9]{7,15}',run))
    m=json.loads(record)
    return dict(version=1,repository_id=1414320559,workflow=flow,ref=REF,source=sha,
                publisher_run=run,attempt=1,environment=ENV,release=m['run'],
                record=RECORD,archive=m['zip'],sealed=m['sealed'],tar=m['tar'],
                manifests={n:r['manifest'] for n,r in m['images'].items()})

def label(challenge):
    context=json.dumps(challenge,sort_keys=True,separators=(',',':')).encode()
    return padding.OAEP(padding.MGF1(hashes.SHA256()), hashes.SHA256(),
                        b'MK-HANDOFF-v1'+hashlib.sha256(context).digest())

def valid(c,expected):
    check(set(c)==set(expected)|{'nonce','recipient','issued','expires'})
    check(all(c[k]==v for k,v in expected.items()))
    check(type(c['issued']) is int and type(c['expires']) is int)
    check(c['issued']<=int(time.time())<c['expires']==c['issued']+600)
    check(re.fullmatch('[0-9a-f]{64}',c['nonce']))
    pub=serialization.load_der_public_key(bytes.fromhex(c['recipient']))
    fingerprint(pub)
    return pub

class Recipient:
    """Run in a single ephemeral process. No serialization or resume."""
    def __init__(self,record,sha,run,flow=FLOW):
        self._lock=Lock()
        self._context=binding(record,sha,run,flow)
        self._key=rsa.generate_private_key(public_exponent=65537,key_size=3072)
        now=int(time.time())
        self.challenge=dict(json.loads(json.dumps(self._context)),nonce=os.urandom(32).hex(),
            issued=now,expires=now+600,recipient=self._key.public_key().public_bytes(
            serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo).hex())
        self._initial=hashlib.sha256(json.dumps(self.challenge,sort_keys=True).encode()).digest()

    def consume(self,packet):
        with self._lock:
            private,self._key=self._key,None
        check(private is not None and len(packet)==384)
        valid(self.challenge,self._context)
        check(self._initial==hashlib.sha256(json.dumps(self.challenge,sort_keys=True).encode()).digest())
        key=private.decrypt(packet,label(self.challenge))
        check(len(key)==32)
        return key

def wrap_after_authentication(record,sha,run,challenge,bundle,read_key,sealed,flow=FLOW):
    # No authorized SHA or executable sender in preparation phase.
    check((sha,run) in APPROVED_PUBLISHERS)
    expected=binding(record,sha,run,flow)
    c=json.loads(json.dumps(challenge))
    pub=valid(c,expected)
    check(recipient_proof(json.dumps(c,sort_keys=True).encode(),sha,run,bundle,APPROVED_PUBLISHERS[sha,run],flow) is True)
    h=hashlib.sha256()
    with sealed.open('rb') as f:
        header=f.read(len(MAGIC)+32+384+12)
        h.update(header)
        for chunk in iter(lambda:f.read(1048576),b''):
            h.update(chunk)
    check(h.hexdigest()==expected['sealed'])
    private=serialization.load_pem_private_key(read_key(),password=None)
    check(header.startswith(MAGIC+fingerprint(private.public_key())))
    secret=private.decrypt(header[-396:-12],OAEP)
    check(len(secret)==32)
    valid(c,expected)
    return pub.encrypt(secret,label(c))

def recipient_proof(data,sha,run,bundle,reviewer_id,flow=FLOW):
    """Check public recipient data on the Mac before opening any owner material."""
    import subprocess,tempfile
    from pathlib import Path
    check(flow in (FLOW,PUBLISH_FLOW))
    repo=flow.split('/.github/')[0]
    def gh(*args):
        return json.loads(subprocess.check_output(['gh',*args],stderr=subprocess.DEVNULL))
    def api(path):
        return gh('api','--hostname','github.com','repos/'+repo+'/'+path)
    with tempfile.TemporaryDirectory() as d:
        f=Path(d)/'recipient.json'
        f.write_bytes(data)
        result,=gh('attestation','verify',str(f),'--repo',repo,'--bundle',str(bundle),
            '--signer-workflow',flow,'--source-ref',REF,'--source-digest',sha,
            '--signer-digest',sha,'--deny-self-hosted-runners','--format','json',
            '--predicate-type','https://slsa.dev/provenance/v1')
        s=result['verificationResult']['statement']
        check(s['subject']==[{'name':'recipient.json','digest':{'sha256':hashlib.sha256(data).hexdigest()}}])
        check(s['predicate']['runDetails']['metadata']['invocationId']==
              'https://github.com/'+repo+'/actions/runs/'+run+'/attempts/1')
    path='actions/runs/'+run
    r=api(path)
    check(r['id']==int(run) and r['run_attempt']==1 and r['status']=='in_progress')
    check(r['event']=='push' and r['head_sha']==sha and r['path']==flow[len(repo)+1:])
    check('refs/heads/'+r['head_branch']==REF and r['repository']['id']==1414320559)
    check(r['head_repository']['id']==1414320559 and r['actor']['id']==96831922
          and r['triggering_actor']['id']==96831922 and reviewer_id==340979120)
    envpath='environments/matrixkeep-aws-staging'
    e=api(envpath)
    check(e['id']==ENV and e['deployment_branch_policy']=={'protected_branches':False,'custom_branch_policies':True})
    rule,=[x for x in e['protection_rules'] if x['type']=='required_reviewers']
    user,=rule['reviewers']
    check(rule['prevent_self_review'] is True and user['type']=='User' and user['reviewer']['id']==reviewer_id)
    policies=api(envpath+'/deployment-branch-policies')
    branch,=policies['branch_policies']
    check(policies['total_count']==1 and branch['type']=='branch' and 'refs/heads/'+branch['name']==REF)
    review,=api(path+'/approvals')
    check(review['state']=='approved' and review['user']['id']==reviewer_id and
          [x['id'] for x in review['environments']]==[ENV])
    return True
