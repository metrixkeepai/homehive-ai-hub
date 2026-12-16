"""Owner-side, post-bootstrap ECR preview only. Does not run apply or publish."""
import hashlib,json,os,re,subprocess,sys,tempfile
from pathlib import Path
from preview import role,STACK,TEMPLATE
from executor_policy import operator,bucket
from identity import verify,ACCOUNT,REGION
from pilot_checks import validate_status
from registry_review import review,expected
from safe_diagnostics import Stop,report

BASE=Path(__file__).resolve().parent
def command(args,env,cwd):
    stage=' '.join(args[:3] if args[0]=='aws' else args[:2])
    if args[0]=='git':stage='git '+args[1]
    try:
        p=subprocess.run(args,env=env,cwd=cwd,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=300)
    except subprocess.TimeoutExpired:
        raise Stop(report(stage,124,stderr=b'deadline exceeded')) from None
    except OSError as err:
        raise Stop(report(stage,126,stderr=str(err).encode())) from None
    if p.returncode:
        if args[:3]==['aws','ecr','describe-repositories'] and b'(RepositoryNotFoundException)' in p.stderr:
            return b'{"verifiedAbsent":true}'
        raise Stop(report(stage,p.returncode,p.stdout,p.stderr))
    return p.stdout
def stack_check(aws):
    desc=aws('cloudformation','describe-stacks','--stack-name',STACK,profile=True)['Stacks']
    if (len(desc)!=1 or desc[0]['StackStatus']!='CREATE_COMPLETE' or
        not desc[0]['StackId'].startswith(f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{STACK}/') or
        {p['ParameterKey']:p['ParameterValue'] for p in desc[0]['Parameters']}!=
        {'OperatorArn':operator,'AlertEmail':'aws-matrixkeep-staging@scalivora.com'}):
        raise ValueError('Unexpected stack or parameters')
    body=aws('cloudformation','get-template','--stack-name',STACK,'--template-stage','Original',profile=True)['TemplateBody']
    if (json.loads(body) if isinstance(body,str) else body)!=json.loads(TEMPLATE.read_bytes()):
        raise ValueError('Live stack template differs')
def local_preview(module):
    # Initial prefix must be empty. Avoid S3 initialization/locking writes by design.
    before,rest=module.split(b'  backend "s3" {')
    block,after=rest.split(b'\n  }',1)
    if hashlib.sha256(block).hexdigest()!='fdf0b036307e11cde3845ef6dbe291d14255203087d7e0ab6e0bb6f87e444e2f':
        raise ValueError('Unreviewed backend')
    return before+after
def plan_args():
    return ['plan','-input=false','-lock=false','-target=aws_ecr_repository.component',
            '-var=alarm_topic=arn:aws:sns:eu-west-2:093466102726:mk-aws-stg-alerts',
            '-out=registry.tfplan','-no-color','-json']

def preview(status,commit,run=command):
    proof=validate_status(status)
    if not re.fullmatch('[0-9a-f]{40}',commit):raise ValueError('Reviewed Git SHA required')
    env={k:v for k,v in os.environ.items() if k in ('PATH','HOME','TMPDIR','LANG','LC_ALL')}
    env.update(AWS_REGION=REGION,AWS_DEFAULT_REGION=REGION,AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',
               AWS_EC2_METADATA_DISABLED='true',CHECKPOINT_DISABLE='1',TF_IN_AUTOMATION='true')
    def git(*args):return run(['git',*args],env,BASE)
    if git('rev-parse','HEAD').decode().strip()!=commit or git('status','--porcelain','--','.').strip():
        raise ValueError('Dirty or unreviewed deployment source')
    def aws(*args,profile=False):
        opts=['--profile','mk-preview'] if profile else []
        return json.loads(run(['aws',*args,*opts,'--region',REGION,'--output','json','--no-cli-pager'],env,BASE))
    with tempfile.TemporaryDirectory(prefix='mkr-',dir='/tmp') as work:
        # Only tracked module files enter the isolated first-plan directory.
        for f in git('ls-files','--','*.tf','.terraform.lock.hcl').decode().splitlines():
            if '/' in f:raise ValueError('Unexpected nested module')
            module=git('show',commit+':deploy/aws/'+f)
            (Path(work)/f).write_bytes(local_preview(module) if f=='foundation.tf' else module)
        def tf(*args):
            # Only the CLI needs the owner's profile. Terraform gets the scoped
            # session via environment, a private HOME and short plugin socket path.
            return run(['terraform',*args],dict(env,HOME=work,TMPDIR=work,
                       AWS_CONFIG_FILE=os.devnull,AWS_SHARED_CREDENTIALS_FILE=os.devnull,
                       AWS_STS_REGIONAL_ENDPOINTS='regional'),work)
        if json.loads(tf('version','-json'))['terraform_version']!='1.12.2':raise ValueError('Require Terraform 1.12.2')
        if role(aws('sts','get-caller-identity',profile=True))!=operator:raise ValueError('Wrong operator')
        stack_check(aws)
        cred=aws('sts','assume-role','--role-arn',f'arn:aws:iam::{ACCOUNT}:role/mk-aws-stg-deploy',
                 '--role-session-name','registry-review-'+commit[:12],'--duration-seconds','900',profile=True)['Credentials']
        env.update(AWS_ACCESS_KEY_ID=cred['AccessKeyId'],AWS_SECRET_ACCESS_KEY=cred['SecretAccessKey'],AWS_SESSION_TOKEN=cred['SessionToken'])
        def guard():
            verify(aws('sts','get-caller-identity'),'deploy',REGION)
            res=aws('s3api','list-objects-v2','--bucket',bucket.split(':::')[1],'--expected-bucket-owner',ACCOUNT,
                    '--prefix','matrixkeep/aws-staging/','--max-keys','1','--no-paginate')
            if res.get('KeyCount')!=0 or res.get('Contents') or res.get('IsTruncated') is not False:
                raise ValueError('Backend is not empty. Require locked planning.')
        guard()
        for name in sorted(expected.values()):
            res=aws('ecr','describe-repositories','--registry-id',ACCOUNT,'--repository-names',name)
            if res!={'verifiedAbsent':True}:raise ValueError('Repository already exists: '+name)
        tf('init','-input=false','-lockfile=readonly','-no-color')
        guard()
        tf(*plan_args())
        path=Path(work)/'registry.tfplan'
        sha=hashlib.sha256(path.read_bytes()).hexdigest()
        creates=review(json.loads(tf('show','-json','registry.tfplan')))
        if hashlib.sha256(path.read_bytes()).hexdigest()!=sha:raise ValueError('Plan changed')
        guard()
        return dict(proof,source=commit,account=ACCOUNT,region=REGION,role='mk-aws-stg-deploy',
                    stack='CREATE_COMPLETE',templateMatched=True,statePrefixEmpty=True,backend='temporary-local-review-only',
                    confirmedAbsent=10,planSHA256=sha,repositories=creates,applied=False)
if __name__=='__main__':
    if len(sys.argv)!=3:raise SystemExit('Usage: python3 -B first_plan.py STATUS_FILE REVIEWED_COMMIT')
    try:
        out=preview(Path(sys.argv[1]).read_bytes(),sys.argv[2])
    except Stop as exc:
        print(json.dumps(exc.payload,indent=2))
        sys.exit(1)
    except (OSError,ValueError,KeyError,TypeError,IndexError) as exc:
        print(json.dumps(report('input / integrity checks',1,stderr=str(exc).encode()),indent=2))
        sys.exit(1)
    print(json.dumps(out,indent=2))
