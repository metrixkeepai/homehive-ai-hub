"""Hosted publication only. No persistent AWS configuration or registry login."""
import json,hashlib,zipfile,base64, os, re, subprocess, sys, tempfile, time, urllib.request, urllib.parse
from datetime import datetime, timezone
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from one_use import PUBLISH_FLOW, REF, RECORD, Recipient
from outbound import PUBLICATION, read_response, OP, NAME, REPO
from transfer_check import record, extract, provenance, verify, validate, parse, raw, check
from oci_export import EvidenceError, NAMES
from ecr_exact import ACCOUNT, REGION, publish
from check_decision_50335977929 import EXPECTED
sys.path.append(str(Path(__file__).resolve().parents[2]/'aws'))
from publish_scans import check as check_scans

ROLE='mk-aws-stg-publish'
AUD='sts.amazonaws.com'
SUB='repo:metrixkeepai@340979120/homehive-ai-hub@1414320559:environment:'+NAME
END=datetime(2026,12,20,7,5,tzinfo=timezone.utc).timestamp()

def claims(c,run,sha):
    expected=dict(iss='https://token.actions.githubusercontent.com',sub=SUB,aud=AUD,
        repository=REPO,repository_id='1414320559',repository_owner_id='340979120',
        ref=REF,ref_type='branch',sha=sha,actor_id=str(OP),actor='MUHAMMEDYOOSUF',
        event_name='push',environment=NAME,run_id=run,run_attempt='1',
        workflow_ref=PUBLISH_FLOW+'@'+REF,workflow_sha=sha,runner_environment='github-hosted')
    check(all(c[k]==v for k,v in expected.items()))
    check(c['nbf']<=time.time()<c['exp'])

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args): return None

class Errors:
    class ImageNotFoundException(Exception): pass
    class ScanNotFoundException(Exception): pass

def call(env,service,op,params,blob=None):
    # Never send arbitrary data via command-line arguments. Use binary files for raw layer bytes.
    with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as t:
        data=Path(t)/'request.json'
        data.write_bytes(raw(params))
        args=['aws',service,op,'--cli-input-json','file://'+str(data),
              '--no-cli-pager','--output','json','--region',REGION,'--no-paginate']
        if blob is not None:
            check(op=='upload-layer-part')
            layer=Path(t)/'part'
            layer.write_bytes(blob)
            args.extend(['--layer-part-blob','fileb://'+str(layer)])
        p=subprocess.run(args,env=env,capture_output=True,timeout=75)
        if p.returncode:
            for action,exc in [('describe-images',Errors.ImageNotFoundException),
                               ('describe-image-scan-findings',Errors.ScanNotFoundException)]:
                if op==action and ('An error occurred ('+exc.__name__+') when calling the ').encode() in p.stderr:
                    raise exc()
            code='API_ERROR'
            for known in ('AccessDeniedException','AccessDenied','ThrottlingException','InvalidParameterException',
                          'RepositoryNotFoundException','ImageTagAlreadyExistsException','LayerAlreadyExistsException',
                          'LayersNotFoundException','ImageDigestDoesNotMatchException','ExpiredToken','ExpiredTokenException'):
                if ('An error occurred ('+known+')').encode() in p.stderr:
                    code=known
                    break
            raise EvidenceError('AWS_'+op.replace('-','_').upper()+'_'+code.upper())
        return parse(p.stdout)

class ECR:
    exceptions=Errors
    def __init__(self,env):
        self.env=env
    def __getattr__(self,method):
        check(method in {'describe_repositories','describe_images','batch_check_layer_availability',
              'initiate_layer_upload','upload_layer_part','complete_layer_upload','put_image',
              'describe_image_scan_findings'})
        def invoke(**args):
            blob=args.pop('layerPartBlob',None)
            return call(self.env,'ecr',method.replace('_','-'),args,blob)
        return invoke

def session(run,sha):
    url=os.environ['ACTIONS_ID_TOKEN_REQUEST_URL']
    check(url.startswith('https://') and re.fullmatch(r'[A-Za-z0-9.-]+\.actions\.githubusercontent\.com',
        urllib.parse.urlparse(url).hostname))
    req=urllib.request.Request(url+('&' if '?' in url else '?')+'audience='+AUD,
        headers={'Authorization':'Bearer '+os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']})
    with urllib.request.build_opener(NoRedirect()).open(req,timeout=15) as res:
        jwt=parse(res.read(32768))['value']
    _,body,_=jwt.split('.')
    claims(parse(base64.urlsafe_b64decode(body+'===')),run,sha)
    name='mk-publish-'+run
    env=dict(PATH=os.environ['PATH'],AWS_MAX_ATTEMPTS='1',AWS_EC2_METADATA_DISABLED='true',
        AWS_CONFIG_FILE='/dev/null',AWS_SHARED_CREDENTIALS_FILE='/dev/null',
        AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',LANG='C.UTF-8')
    # STS validates the signature and role trust before any registry interaction.
    s=call(env,'sts','assume-role-with-web-identity',dict(RoleArn=f'arn:aws:iam::{ACCOUNT}:role/{ROLE}',
           RoleSessionName=name,WebIdentityToken=jwt,DurationSeconds=900))
    check(s['SubjectFromWebIdentityToken']==SUB and s['Audience']==AUD)
    c=s['Credentials']
    env.update(AWS_ACCESS_KEY_ID=c['AccessKeyId'],AWS_SECRET_ACCESS_KEY=c['SecretAccessKey'],
               AWS_SESSION_TOKEN=c['SessionToken'])
    who=call(env,'sts','get-caller-identity',{})
    check(who['Account']==ACCOUNT and who['Arn']==s['AssumedRoleUser']['Arn']==
          f'arn:aws:sts::{ACCOUNT}:assumed-role/{ROLE}/{name}')
    deadline=min(END,datetime.fromisoformat(c['Expiration'].replace('Z','+00:00')).timestamp())-30
    return env,who,deadline

def mark(folder,value):
    (folder/'status').write_text(value)

def inputs(folder,sha,run):
    # Verify the exact, previously signed clearance rather than searching by subject.
    mark(folder,'clearance-archive')
    archive=folder/'clearance.zip'
    check(hashlib.sha256(archive.read_bytes()).hexdigest()=='bbfe2cd549f33c21021167ca9bc57a1770e5fd9062690d62c05c9d7cc9bebd23')
    bundle=folder/'clearance.sigstore.json'
    with zipfile.ZipFile(archive) as z:
        check(z.read('candidate.json')==record())
        check(hashlib.sha256(z.read('decision.json')).hexdigest()==EXPECTED)
        bundle.write_bytes(z.read(bundle.name))
    provenance(folder/'proof.zip',bundle,lambda stage:mark(folder,stage))
    mark(folder,'sealed-archive')
    m=parse(record())
    sealed=folder/'matrixkeep.sealed'
    extract(folder/'encrypted.zip',sealed,m)
    mark(folder,'ephemeral-recipient')
    recipient=Recipient(record(),sha,run,PUBLISH_FLOW)
    return m,sealed,recipient,bundle

def execute(folder):
    run,sha=os.environ['GITHUB_RUN_ID'],os.environ['GITHUB_SHA']
    check(os.environ['GITHUB_WORKFLOW_REF']==PUBLISH_FLOW+'@'+REF and
          os.environ['GITHUB_RUN_ATTEMPT']=='1' and os.environ['GITHUB_ACTOR_ID']==str(OP)
          and os.environ['RUNNER_ENVIRONMENT']=='github-hosted' and os.environ['GITHUB_REF']==REF
          and os.environ['GITHUB_REPOSITORY_ID']=='1414320559')
    check(parse(Path(__file__).with_name('publication-request-50335977929-r3.json').read_bytes())==PUBLICATION)
    check(time.time()+1200<END)
    token=os.environ.pop('MK_READER')
    m,sealed,r,bundle=inputs(folder,sha,run)
    tmp=folder/'challenge.tmp'
    tmp.write_text(json.dumps(r.challenge,sort_keys=True))
    tmp.rename(folder/'recipient.json')
    mark(folder,'recipient')
    while not (folder/'proof.ready').exists():
        check(time.time()<r.challenge['expires']-60)
        time.sleep(1)
    key=r.consume(read_response(run,r.challenge,token))
    del token
    mark(folder,'authenticated-oci')
    with tempfile.TemporaryDirectory(dir=folder) as local:
        root=Path(local)
        try:
            validate(sealed,key,m,root)
        finally:
            del key
        verify(bundle)
        check(time.time()+900<END)
        mark(folder,'oidc')
        env,who,deadline=session(run,sha)
        try:
            mark(folder,'registry-or-scan-reconcile-before-any-retry')
            repos=publish(ECR(env),root/'mk-evidence-oci',m,deadline)
        finally:
            env.clear()
    report=dict(identity=who,region=REGION,revision=m['revision'],repositories=repos)
    check(check_scans(report)['digests']=={n:r['manifest'] for n,r in m['images'].items()})
    verify(bundle)
    report.update(release=m['run'],record=RECORD,decision=EXPECTED,source=sha,publicationRun=run,
        validatedRun=PUBLICATION['validated'],platform='linux/amd64',published=True,deployAuthorized=False,
        restorationVerified=False,verifiedUTC=datetime.now(timezone.utc).isoformat())
    temp=folder/'receipt.tmp'
    temp.write_bytes(raw(report))
    temp.rename(folder/'publication.json')

def main(folder):
    try:
        execute(folder)
    except Exception as error:
        status=folder/'status'
        stage=status.read_text() if status.exists() else 'initial-identity'
        if not re.fullmatch('[a-z0-9-]{1,64}',stage):
            stage='unknown'
        # No exception text, source lines, arguments, paths or local variables.
        tb=error.__traceback__
        source='exact_runner.py:0'
        while tb:
            path=Path(tb.tb_frame.f_code.co_filename)
            if path.parent in (Path(__file__).parent,Path(__file__).parents[2]/'aws') and re.fullmatch('[a-z0-9_]+[.]py',path.name):
                source=path.name+':'+str(tb.tb_lineno)
            tb=tb.tb_next
        if isinstance(error,EvidenceError) and re.fullmatch('[A-Z0-9_]{2,96}',error.code):
            component='registry'
            tb=error.__traceback__
            while tb:
                frame=tb.tb_frame
                if Path(frame.f_code.co_filename).name=='ecr_exact.py':
                    target=frame.f_locals.get('target')
                    if isinstance(target,dict):
                        for n in NAMES:
                            if target.get('repositoryName')=='mk-aws-stg/'+n:
                                component=n
                tb=tb.tb_next
            stage=stage+'-'+component+'-'+error.code.lower().replace('_','-')
        mark(folder,stage+':'+type(error).__name__+':'+source)
        (folder/'failed').touch()
        sys.exit(1)

if __name__=='__main__':
    os.umask(0o077)
    main(Path(sys.argv[1]))
