"""Owner Mac only. Create and inspect one unexecuted staging UPDATE preview."""
import hashlib, json, os, subprocess, sys, tempfile
from pathlib import Path

BASE='f6e324d4e8422ec1ab31c83ae2b8014985212b3b'
HEAD='252a3999382c8c9cfafddfddcae04829120e00a0'
RUN='50489148315'
REPO='metrixkeepai/homehive-ai-hub'
REL=Path('deploy/aws-components/release')
OP='arn:aws:sts::093466102726:assumed-role/AWSReservedSSO_MatrixKeepStagingOperator_bf76fb0451b66513/matrixkeep-operator'

def check(ok,msg):
    if not ok: raise ValueError(msg)

def out(*args):
    return subprocess.check_output(args,timeout=100).decode().strip()

def preview(root):
    src=root/REL
    sys.path.insert(0,str(src))
    import publication_review as p
    import publication_packet as packet
    from check_decision_50335977929 import verify
    import zipfile
    check(p.aws('sts','get-caller-identity')['Arn']==OP,'Wrong staging operator')
    check(packet.verify_request(BASE,RUN)==HEAD,'Request mismatch')
    archive=root.parent/'proof.zip'
    with archive.open('xb') as f:
        subprocess.run(['gh','api','--hostname','github.com','repos/'+REPO+'/actions/artifacts/17309658048/zip'],stdout=f,check=True,timeout=60)
    check(hashlib.sha256(archive.read_bytes()).hexdigest()=='bbfe2cd549f33c21021167ca9bc57a1770e5fd9062690d62c05c9d7cc9bebd23','Clearance archive mismatch')
    bundle=root.parent/'proof.json'
    with zipfile.ZipFile(archive) as z:
        bundle.write_bytes(z.read('clearance.sigstore.json'))
    verify(bundle)
    report=p.unpack(out('python3','-IB',str(src/'publication_packet.py'),RUN,BASE))
    d=Path.home()/report['path']
    print('Private packet:',d,flush=True)
    name=report['expectedName']
    start=p.datetime.strptime(report['start'],'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=p.timezone.utc)
    check(report['request']==HEAD and report['stack']==p.EXACT_STACK and name==p.name('open',start,RUN),'Invalid packet')
    check((d/'open.json').read_bytes()==p.raw(p.window(start,RUN)) and (d/'restore.json').read_bytes()==p.raw(p.original()),'Invalid templates')
    check(p.datetime.now(p.timezone.utc)+p.timedelta(minutes=15)<start and start+p.timedelta(minutes=60)<p.EXPIRY,'Insufficient time')
    check(packet.verify_request(BASE,RUN)==HEAD,'Request drift')
    aws=['aws','--profile','mk-preview','--region','eu-west-2','--no-cli-pager','--output','json','cloudformation']
    print('Opening preview only:',name,flush=True)
    data=p.unpack(out(*aws,'create-change-set','--stack-name',p.EXACT_STACK,'--change-set-name',name,
        '--change-set-type','UPDATE','--template-body',(d/'open.json').as_uri(),
        '--parameters','ParameterKey=OperatorArn,UsePreviousValue=true','ParameterKey=AlertEmail,UsePreviousValue=true',
        '--capabilities','CAPABILITY_NAMED_IAM','--client-token',name))
    arn=data['Id']
    print('Preview ARN:',arn,flush=True)
    check(data['StackId']==p.EXACT_STACK,'Stack mismatch')
    (d/'preview.json').write_bytes(p.raw(data))
    subprocess.run([*aws,'wait','change-set-create-complete','--stack-name',p.EXACT_STACK,'--change-set-name',arn],check=True,timeout=300)
    result=p.unpack(out('python3','-IB',str(src/'publication_review.py'),'review','--run',RUN,'--start',report['start'],'--change',arn))
    check(result['change']==arn and result['authorized'] is False,'Review failed')
    (d/'opening-review.json').write_bytes(p.raw(result))
    policy=result.pop('executorPolicy')
    check(p.digest(policy)==result['executorSHA256'],'Executor mismatch')
    (d/'opening-executor.json').write_bytes(p.raw(policy))
    result.update(restoreName=report['restoreName'],restoreBy=p.utc(start+p.timedelta(minutes=60)),request=HEAD)
    print(json.dumps(result,indent=2))
    print('STOP. Preview only. No execution or approval.')

def main():
    os.umask(0o077)
    for k in list(os.environ):
        if k.startswith('AWS_') or k in ('GH_DEBUG','GH_TOKEN','GITHUB_TOKEN'):del os.environ[k]
    os.environ.update(GH_HOST='github.com',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true',AWS_MAX_ATTEMPTS='1')
    home=Path.home()/'mk-preview'
    os.chdir(home)
    check(out('git','rev-parse','FETCH_HEAD')==HEAD and out('git','rev-parse',HEAD+'^')==BASE,'Fetch exact request branch first')
    with tempfile.TemporaryDirectory(dir=Path.home(),prefix='.mk-check-') as tmp:
        root=Path(tmp)/'src'
        subprocess.run(['git','-c','core.hooksPath=/dev/null','worktree','add','--detach',str(root),BASE],check=True)
        try:
            os.chdir(root)
            preview(root)
        finally:
            os.chdir(home)
            subprocess.run(['git','worktree','remove',str(root)],check=True)
if __name__=='__main__':
    try: main()
    except Exception as e:
        sys.exit('STOP. Do not retry or approve. '+(str(e) if isinstance(e,ValueError) else type(e).__name__))
