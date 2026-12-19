"""Owner Mac only. Reviewed base, exact window, two separate federated sessions."""
import datetime as dt, hashlib, json, os, re, stat, subprocess as sp, sys, tempfile, time, zipfile
from pathlib import Path
BASE='f6e324d4e8422ec1ab31c83ae2b8014985212b3b'
HEAD='252a3999382c8c9cfafddfddcae04829120e00a0'
RUN='50489148315'
REL=Path('deploy/aws-components/release')
HOME=Path.home()
ROOT=HOME/'mk-preview'
D=HOME/'mk-publication-50489148315-20261219141200'
ARN='arn:aws:cloudformation:eu-west-2:093466102726:changeSet/open-publish-50335977929-50489148315-20261219141200/8d7adf75-9eab-4599-a367-aba9b7b4b595'
STAMP='2026-12-19T14:12:00Z'
START=dt.datetime(2026,12,19,14,12,tzinfo=dt.timezone.utc)
T=START.timestamp()
PIN='8d7d86816664d28bb447f01b4c1ab0fbb4788530c1cddaece2967841f2ab026f'
ZIP=HOME/'.mk-50335977929-recovery'/'patched-50335977929.zip'
KEY=HOME/'.matrixkeep-release-20261217'/'unwrap.pem'
def need(ok,msg):
    if not ok: raise ValueError(msg)
def out(*args,env=None):
    return sp.check_output(args,env=env,timeout=100).decode().strip()
def tool(script,*args):
    return ['python3','-IB',str(REL/script),*args]
def exclusive(name,data):
    with (D/name).open('xb') as f: f.write(p.raw(data))
def read(name):return p.unpack((D/name).read_bytes())
def check_packet():
    need(not D.is_symlink() and D.stat().st_uid==os.getuid() and not D.stat().st_mode&0o077,'Private packet permissions')
    report=read('review.json')
    need(report['start']==STAMP and report['request']==HEAD and report['client']==BASE and report['run']==RUN and report['stack']==p.EXACT_STACK and not report['authorized'],'Packet identity')
    need(read('open.json')==p.window(START,RUN) and read('restore.json')==p.original(),'Template mismatch')
    need(read('opening-review.json')['change']==ARN and p.digest(read('opening-executor.json'))==PIN,'Opening policy mismatch')
    need(p.aws('sts','get-caller-identity')['Arn']=='arn:aws:sts::093466102726:assumed-role/AWSReservedSSO_MatrixKeepStagingOperator_bf76fb0451b66513/matrixkeep-operator','Operator mismatch')
def audit(live):
    expected=p.window(START,RUN) if live else p.original()
    def iam(action,*args):
        return p.unpack(p.aws_read(['aws','iam',action,'--role-name',p.ROLE,*args,'--profile','mk-preview','--region',p.REGION,'--no-cli-pager','--output','json'],env=dict(os.environ),timeout=45))
    print('IAM readback',a.audit(iam,expected['Resources']['PublishRole']['Properties']),flush=True)
def signcheck():
    from check_decision_50335977929 import verify
    with tempfile.TemporaryDirectory(dir=D) as folder:
        z=Path(folder)/'clearance.zip'
        with z.open('xb') as f:
            sp.run(['gh','api','repos/'+packet.REPO+'/actions/artifacts/17309658048/zip'],stdout=f,check=True,timeout=60)
        need(hashlib.sha256(z.read_bytes()).hexdigest()=='bbfe2cd549f33c21021167ca9bc57a1770e5fd9062690d62c05c9d7cc9bebd23','Clearance archive')
        proof=z.with_suffix('.json')
        with zipfile.ZipFile(z) as archive:proof.write_bytes(archive.read('clearance.sigstore.json'))
        verify(proof)
def preflight():
    need(time.time()<T+300,'Opening expired')
    need(packet.verify_request(BASE,RUN)==HEAD,'Request mismatch')
    signcheck()
    audit(False)
    need(not KEY.is_symlink() and KEY.is_file() and KEY.stat().st_uid==os.getuid() and not KEY.stat().st_mode&0o077 and KEY.stat().st_nlink==1,'Owner key unavailable')
    h=hashlib.sha256()
    with ZIP.open('rb') as f:
        for chunk in iter(lambda:f.read(1048576),b''):h.update(chunk)
    need(h.hexdigest()=='c099b48ecd1b99c3546dbe22627d3cb5d4ef6be7a4349bb29fc1c3466b5184bc','Encrypted archive mismatch')
    for k,v in [('sso_account_id',p.ACCOUNT),('sso_role_name','MatrixKeepBootstrapExecutor')]:
        need(out('aws','configure','get',k,'--profile','mk-bootstrap')==v,'Check mk-bootstrap profile')
    verify_change(False)
    print('PASS staging operator, IAM baseline, request, clearance, retained archive, local key permissions and opening preview',flush=True)
def verify_change(restore):
    direction='restore' if restore else 'open'
    arn=read('restore-preview.json')['Id'] if restore else ARN
    if restore:
        p.inspect(START,RUN,direction,arn,dt.datetime.now(dt.timezone.utc))
    else:
        from renew_50489148315 import verify_inventory
        retired=verify_inventory(START,arn)
        need(retired==read('preview-history.json') and p.digest(retired)==read('review.json')['archiveSHA256'],'Retired inventory drift')
    fresh=dt.datetime.fromisoformat(read('restore-review.json')['freshSessionUTC'].replace('Z','+00:00')) if restore else START-dt.timedelta(minutes=5)
    doc=p.executor_policy(direction,RUN,START,arn,fresh,p.EXPIRY)
    if restore:
        need(p.digest(doc)==read('restore-review.json')['executorSHA256'] and doc==read('restore-executor.json'),'Restore policy mismatch')
    else:need(p.digest(doc)==PIN,'Opening drift')
    return arn,fresh.timestamp(),p.digest(doc)
def pause_until(epoch):
    if time.time()<epoch:
        print('Waiting until',dt.datetime.fromtimestamp(epoch,dt.timezone.utc).isoformat(),flush=True)
    while time.time()<epoch:time.sleep(max(0,min(5,epoch-time.time())))
def execute(restore,confirmed=None):
    arn,fresh,digest=verify_change(restore)
    limit=T+(3600 if restore else 300)
    if restore:need(confirmed==digest,'Restore not confirmed')
    pause_until(fresh+3)
    need(time.time()<limit,'Executor expired')
    with tempfile.TemporaryDirectory(dir=D) as home:
        env=dict(os.environ,HOME=home,AWS_CONFIG_FILE=str(HOME/'.aws/config'),AWS_SHARED_CREDENTIALS_FILE=os.devnull)
        aws=['aws','--profile','mk-bootstrap','--region',p.REGION,'--no-cli-pager','--output','json']
        print('Open the displayed AWS URL in a private browser and use matrixkeep-operator. Do not share the code.',flush=True)
        sp.run([*aws,'sso','login','--use-device-code','--no-browser'],env=env,check=True,timeout=240)
        who=p.unpack(out(*aws,'sts','get-caller-identity',env=env))
        need(who['Account']==p.ACCOUNT and re.fullmatch(r'arn:aws:sts::093466102726:assumed-role/AWSReservedSSO_MatrixKeepBootstrapExecutor_[0-9a-f]{16}/matrixkeep-operator',who['Arn']),'Wrong executor')
        print('Verified',who['Arn'],flush=True)
        pause_until(max(fresh+3,T+2))
        if not restore:
            need(packet.verify_request(BASE,RUN)==HEAD,'Publication no longer waiting')
            audit(False)
        need(verify_change(restore)==(arn,fresh,digest) and time.time()<limit-5,'Drift or insufficient time')
        label='restore' if restore else 'open'
        exclusive(label+'-attempt.json',dict(arn=arn,policy=digest))
        print('Submitting exact',label,'change once',flush=True)
        sp.run([*aws,'cloudformation','execute-change-set','--stack-name',p.EXACT_STACK,'--change-set-name',arn,'--client-request-token',arn.split('/')[1]],env=env,check=True,timeout=80)
    for _ in range(45):
        stack=p.aws('cloudformation','describe-stacks','--stack-name',p.EXACT_STACK)['Stacks'][0]
        status=stack['StackStatus']
        need(status in ['UPDATE_IN_PROGRESS','UPDATE_COMPLETE_CLEANUP_IN_PROGRESS','UPDATE_COMPLETE'],'Check stack '+status)
        if status=='UPDATE_COMPLETE':
            body=p.aws('cloudformation','get-template','--stack-name',p.EXACT_STACK,'--template-stage','Original')['TemplateBody']
            if isinstance(body,str):body=p.unpack(body)
            if body==(p.original() if restore else p.window(START,RUN)):break
        time.sleep(4)
    else:raise ValueError('Stack status uncertain. Check live before any further action.')
    sp.run(tool('audit_publication.py','restored' if restore else 'active',RUN,STAMP,'mk-preview'),check=True)
def prepare_restore():
    need(time.time()<T+3600,'Restore executor expired')
    report,_=p.inspect(START,RUN,'restore',None,dt.datetime.now(dt.timezone.utc))
    name=report['expectedName']
    need(name==read('review.json')['restoreName'],'Restoration name drift')
    aws=['aws','--profile','mk-preview','--region',p.REGION,'--no-cli-pager','--output','json','cloudformation']
    data=p.unpack(out(*aws,'create-change-set','--stack-name',p.EXACT_STACK,'--change-set-name',name,
        '--change-set-type','UPDATE','--template-body',(D/'restore.json').as_uri(),
        '--parameters','ParameterKey=OperatorArn,UsePreviousValue=true','ParameterKey=AlertEmail,UsePreviousValue=true',
        '--capabilities','CAPABILITY_NAMED_IAM','--client-token',name))
    exclusive('restore-preview.json',data)
    print('RESTORE ARN',data['Id'],flush=True)
    need(data['StackId']==p.EXACT_STACK,'Unexpected stack')
    sp.run([*aws,'wait','change-set-create-complete','--stack-name',p.EXACT_STACK,'--change-set-name',data['Id']],check=True,timeout=260)
    report=p.unpack(out(*tool('publication_review.py','review','--run',RUN,'--start',STAMP,'--direction','restore','--change',data['Id'])))
    doc=report.pop('executorPolicy')
    exclusive('restore-executor.json',doc)
    exclusive('restore-review.json',report)
    verify_change(True)
    print('SEND THIS RESTORE REVIEW TO CHAT NOW',json.dumps(report,indent=2),flush=True)
def receipt():
    from publish_scans import check
    from check_decision_50335977929 import EXPECTED, PIN as CANDIDATE
    sp.run(tool('audit_publication.py','restored',RUN,STAMP,'mk-preview'),check=True)
    row=packet.api('actions/runs/'+RUN)
    need(row['head_sha']==HEAD and row['run_attempt']==1 and row['conclusion']=='success' and row['path']==packet.FLOW,'No successful publication receipt')
    name='publication-'+RUN
    with tempfile.TemporaryDirectory(dir=D) as temp:
        sp.run(['gh','run','download',RUN,'-R',packet.REPO,'-n',name,'-D',temp],check=True)
        f=Path(temp)/'publication.json'
        proof=p.unpack(out('gh','attestation','verify',str(f),'--repo',packet.REPO,'--signer-workflow',packet.REPO+'/'+packet.FLOW,'--source-ref','refs/heads/'+packet.BRANCH,'--source-digest',HEAD,'--signer-digest',HEAD,'--deny-self-hosted-runners','--format','json'))
        inv='https://github.com/'+packet.REPO+'/actions/runs/'+RUN+'/attempts/1'
        need(any(item['verificationResult']['statement']['predicate']['runDetails']['metadata']['invocationId']==inv for item in proof),'Receipt signer')
        data=p.unpack(f.read_bytes())
        expected=p.unpack((REL.parent/'security/retained-50335977929.json').read_bytes())
        need(data['source']==HEAD and data['release']==p.RELEASE and data['validatedRun']=='50488293371' and data['publicationRun']==RUN and data['decision']==EXPECTED and data['record']==CANDIDATE and data['published'] is True and data['deployAuthorized'] is False and data['revision']==expected['revision'],'Wrong publication')
        need(check(data)['digests']=={k:v['manifest'] for k,v in expected['images'].items()},'Digest or scan mismatch')
        dest=D/'publication.json'
        if dest.exists():need(dest.read_bytes()==f.read_bytes(),'Receipt drift')
        else:
            with dest.open('xb') as handle:handle.write(f.read_bytes())
        print('PASS signed receipt, ten digests and scan checks',hashlib.sha256(f.read_bytes()).hexdigest())
    for kind in ['secrets','variables']:
        need(packet.api('environments/matrixkeep-aws-staging/'+kind)['total_count']==0,'Check GitHub environment '+kind)
    print('PASS empty GitHub environment mailbox. Confirm executor removal separately.')
def recover_open(manager):
    need(read('open-attempt.json')==dict(arn=ARN,policy=PIN),'Wrong attempt')
    for _ in range(30):
        stack,=p.aws('cloudformation','describe-stacks','--stack-name',p.EXACT_STACK)['Stacks']
        if stack['StackStatus']=='UPDATE_COMPLETE':
            cs=p.aws('cloudformation','describe-change-set','--stack-name',p.EXACT_STACK,'--change-set-name',ARN)
            body=p.aws('cloudformation','get-template','--stack-name',p.EXACT_STACK,'--template-stage','Original')['TemplateBody']
            if isinstance(body,str):body=p.unpack(body)
            if body==p.window(START,RUN) and cs['ExecutionStatus']=='EXECUTE_COMPLETE':
                prepare_restore()
                return
            if body==p.original() and cs['ExecutionStatus']=='AVAILABLE':
                audit(False)
                manager.cancel_before_execution()
                return
        time.sleep(4)
    raise ValueError('Uncertain stack. Reconcile immediately. No automatic retries.')
def main(mode):
    global p,a,packet
    sys.path.insert(0,str(Path(__file__).resolve().parent))
    import fresh_admin as manager
    manager.profile='mk-admin'
    need(manager.OPEN==PIN and manager.D==D,'Administrator binding')
    os.umask(0o077)
    for k in list(os.environ):
        if k.startswith('AWS_') or k in ('GH_DEBUG','GH_TOKEN','GITHUB_TOKEN'):del os.environ[k]
    os.environ.update(GH_HOST='github.com',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true',AWS_MAX_ATTEMPTS='1')
    os.chdir(ROOT)
    with tempfile.TemporaryDirectory(dir=HOME,prefix='.mk-window-') as tmp:
        root=Path(tmp)/'src'
        sp.run(['git','-c','core.hooksPath=/dev/null','worktree','add','--detach',str(root),BASE],check=True)
        try:
            os.chdir(root)
            sys.path.insert(0,str(root/REL))
            import publication_review as p, audit_publication as a, publication_packet as packet
            check_packet()
            if mode=='check':preflight()
            elif mode=='open':
                preflight()
                manager.main('check')
                need(time.time()<T-120,'Too late for new provisioning')
                need(not (D/'open-attempt.json').exists(),'Prior execution attempt')
                try:
                    manager.main('open')
                    execute(False)
                except BaseException:
                    if not (D/'open-attempt.json').exists():
                        manager.cancel_before_execution()
                    else:
                        print('Opening attempt recorded. Checking live status. Do not retry.')
                        recover_open(manager)
                    raise
                try:
                    need(time.time()<T+420,'Insufficient publication time')
                    sp.run(['bash',str(REL/'owner-channel.sh'),BASE,RUN,'publish',STAMP,'mk-preview'],check=True)
                finally:
                    print('Preparing immediate restoration. Revoke the temporary GitHub token.',flush=True)
                    prepare_restore()
            elif mode=='prepare-restore':prepare_restore()
            elif mode=='recover':recover_open(manager)
            elif mode=='restore':
                _,_,expected=verify_change(True)
                confirmed=input('Paste the independently verified RESTORE SHA256: ').strip()
                need(expected==confirmed,'Restoration mismatch')
                need(not (D/'restore-attempt.json').exists(),'Restoration attempt already recorded')
                manager.main('restore',confirmed)
                execute(True,confirmed)
                manager.main('close')
                print('RESTORED and temporary executor removed.',flush=True)
                receipt()
            elif mode=='close':
                sp.run(tool('audit_publication.py','restored',RUN,STAMP,'mk-preview'),check=True)
                manager.main('close')
            elif mode=='receipt':receipt()
            else:raise ValueError('Expected check, open, prepare-restore, restore or receipt')
        finally:
            os.chdir(ROOT)
            sp.run(['git','worktree','remove',str(root)],check=True)
if __name__=='__main__':
    try:main(*sys.argv[1:])
    except (Exception,KeyboardInterrupt) as e:
        sys.exit('STOP. Share status now. Do not retry an execution. '+(str(e) if type(e)==ValueError else type(e).__name__))
