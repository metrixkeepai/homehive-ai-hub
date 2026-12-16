"""Owner-only remote S3 plan. Never upload the private plan or run apply here."""
import configparser,hashlib,json,os,re,sys,tempfile
from pathlib import Path
from first_plan import command,stack_check,role,operator,BASE,verify,Stop,report,local_preview
from pilot_checks import validate_status,unique
from registry_gate import (require,inspect_bucket,evidence,backend,locked_review,plan_args,check_state,
    ACCOUNT,REGION,SOURCE,STATUS,PREVIEW,BUCKET,KEY,expected)

def state_config(home,work):
    # Reuse the existing Identity Center token cache without editing the user config.
    source=configparser.RawConfigParser()
    source.read(home/'.aws/config')
    profile=source['profile mk-preview']
    cfg=configparser.RawConfigParser()
    if 'sso_session' in profile:
        session=profile['sso_session']
        section='sso-session '+session
        cfg[section]={k:source[section][k] for k in ['sso_start_url','sso_region','sso_registration_scopes'] if k in source[section]}
        require(cfg[section]['sso_region']==REGION,'SSO region')
        ref=dict(sso_session=session)
    else:
        require(profile['sso_region']==REGION,'SSO region')
        ref=dict(sso_start_url=profile['sso_start_url'],sso_region=REGION)
    cfg['profile mk-state']=dict(ref,sso_account_id=ACCOUNT,sso_role_name='MatrixKeepRegistryState',region=REGION)
    location=work/'state-config'
    with location.open('x') as f:cfg.write(f)
    return str(location)

def plan(sha):
    os.umask(0o077)
    require(re.fullmatch('[a-f0-9]{40}',sha),'Commit')
    home=Path.home()
    evidence((home/f'mk-registry-review-{SOURCE}.json').read_bytes())
    proof=validate_status((home/'mk-bootstrap-status.json').read_bytes())
    require(proof['statusSHA256']==STATUS,'Status mismatch')
    env=dict(PATH=os.environ['PATH'],HOME=str(home),AWS_REGION=REGION,AWS_DEFAULT_REGION=REGION,
        AWS_EC2_METADATA_DISABLED='true',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',
        CHECKPOINT_DISABLE='1',TF_IN_AUTOMATION='true')
    def git(*args):return command(['git',*args],env,BASE)
    require(git('rev-parse','HEAD').decode().strip()==sha and not git('status','--porcelain','--','.').strip(),'Checkout')
    with tempfile.TemporaryDirectory(dir='/tmp',prefix='mkl-') as tmp:
        work=Path(tmp)
        for name in git('ls-files','--','*.tf','.terraform.lock.hcl').decode().splitlines():
            require('/' not in name,'Nested module')
            data=git('show',sha+':deploy/aws/'+name)
            if name=='foundation.tf':local_preview(data) # Check pinned block hash, retain original backend.
            (work/name).write_bytes(data)
        def cli(args,runenv):
            return json.loads(command(['aws',*args,'--region',REGION,'--output','json','--no-cli-pager'],runenv,work))
        def aws(*args,profile=True):
            return cli([*args,'--profile','mk-preview'],env)
        require(role(aws('sts','get-caller-identity'))==operator,'Operator')
        stack_check(aws)
        state=cli(['configure','export-credentials','--profile','mk-state','--format','process'],dict(env,AWS_CONFIG_FILE=state_config(home,work),AWS_SHARED_CREDENTIALS_FILE=os.devnull))
        deploy=aws('sts','assume-role','--role-arn',f'arn:aws:iam::{ACCOUNT}:role/mk-aws-stg-deploy',
            '--role-session-name','registry-plan-'+sha[:12],'--duration-seconds','900')['Credentials']
        creds=work/'sessions'
        with creds.open('x') as f:
            for name,c in [('default',deploy),('mk-state',state)]:
                print('['+name+']',file=f)
                for field,key in [('aws_access_key_id','AccessKeyId'),('aws_secret_access_key','SecretAccessKey'),('aws_session_token','SessionToken')]:
                    require(c[key] and not re.search(r'\s',c[key]),'Temporary session')
                    print(field+'='+c[key],file=f)
        isolated=dict(env,HOME=tmp,TMPDIR=tmp,AWS_SHARED_CREDENTIALS_FILE=str(creds),AWS_CONFIG_FILE=os.devnull,
            AWS_STS_REGIONAL_ENDPOINTS='regional')
        def api(*args,profile='default'):return cli([*args,'--profile',profile],isolated)
        def s3(action,*args):
            return api('s3api',action,'--bucket',BUCKET,'--expected-bucket-owner',ACCOUNT,*args,profile='mk-state')
        def guard():
            who=api('sts','get-caller-identity',profile='mk-state')
            require(who['Account']==ACCOUNT and re.fullmatch(
                f'arn:aws:sts::{ACCOUNT}:assumed-role/AWSReservedSSO_MatrixKeepRegistryState_[a-f0-9]{{16}}/matrixkeep-operator',who['Arn']),'State identity')
            verify(api('sts','get-caller-identity'),'deploy',REGION)
            for name in sorted(expected.values()):
                require(api('ecr','describe-repositories','--registry-id',ACCOUNT,'--repository-names',name)=={'verifiedAbsent':True},'Collision')
        def tf(*args):return command(['terraform',*args],isolated,work)
        require(json.loads(tf('version','-json'))['terraform_version']=='1.12.2','Version')
        guard()
        inspect_bucket(s3)
        check_state(s3)
        tf('init','-input=false','-lockfile=readonly','-backend-config=profile=mk-state','-no-color')
        backend(json.loads((work/'.terraform/terraform.tfstate').read_bytes()))
        check_state(s3)
        tf(*plan_args())
        path=work/'registry.tfplan'
        blob=path.read_bytes()
        names=locked_review(json.loads(tf('show','-json',path.name),object_pairs_hook=unique))
        require(path.read_bytes()==blob,'Plan changed')
        guard()
        check_state(s3)
        dest=Path(tempfile.mkdtemp(dir=home,prefix='.mk-private-registry-'))
        with (dest/path.name).open('xb') as f:f.write(blob)
        digest=hashlib.sha256(blob).hexdigest()
        require(hashlib.sha256((dest/path.name).read_bytes()).hexdigest()==digest,'Saved plan')
        print('Private plan retained locally in ~/'+dest.name+' (never share)',file=sys.stderr)
        return dict(source=sha,account=ACCOUNT,region=REGION,role='mk-aws-stg-deploy',previewSHA256=PREVIEW,
            backend=BUCKET+'/'+KEY,lockDuringPlan=True,statePrefixEmpty=True,
            planSHA256=digest,create=names,update=0,delete=0,immutable=True,scanOnPush=True,
            encryption='AES256',forceDelete=False,applied=False)

if __name__=='__main__':
    try:result=plan(sys.argv[1])
    except Stop as exc:
        result=exc.payload
        if result['stage']=='aws configure export-credentials':
            result['diagnostics'][0]['nextStep']='Check the operator assignment for MatrixKeepRegistryState and the existing SSO session.'
        if result['stage'] in ['terraform plan','terraform init']:
            result['lockAdvice']='Leave any contested lock intact. Never force unlock or disable locking.'
    except Exception as exc:
        result=report('locked registry preflight',1,stderr=str(exc).encode())
        if type(exc) is ValueError and exc.args and exc.args[0] in ('State identity','Operator','Collision','State changed','Nonempty state','Unexpected state or lock','Wrong preview','Unexpected backend','Unsafe repository','Transport policy','State protection','Status mismatch'):
            result['check']=exc.args[0]
    print(json.dumps(result,indent=2))
    sys.exit(int('planSHA256' not in result))
