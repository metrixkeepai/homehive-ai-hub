"""Verify the one retained owner plan. No implicit retry, replan, IAM edit or rollback."""
import json,os,re,sys,tempfile,subprocess
from pathlib import Path
from datetime import datetime,timezone,timedelta
from registry_window import (require,private_plan,hashof,DIGEST,SOURCE,ACCOUNT,REGION,ROLE,
    NAMES,KEY,BUCKET,LOCK,session,template,original,utc,check_plan,unique,policy)
from first_plan import BASE,command,role,operator,verify,STACK,Stop
from registry_gate import inspect_bucket,check_state,backend
from registry_receipt import inspect

def state_receipt(state):
    require(state['version']==4 and len(state['resources'])>0,'Unexpected state')
    seen=[]
    for resource in state['resources']:
        if resource['mode']=='data':continue
        require(resource['type']=='aws_ecr_repository' and resource['name']=='component'
                and not resource.get('module'),'Unexpected state resource')
        for obj in resource['instances']:
            name=obj['attributes']['name']
            require(not obj.get('deposed') and obj.get('status')!='tainted' and
                    name=='mk-aws-stg/'+obj['index_key'] and obj['attributes']['id']==name,'State mismatch')
            seen.append(name)
    require(sorted(seen)==NAMES,'Incomplete state')

def run(head,mode):
    os.umask(0o077)
    require(mode in ('--verify','--apply-reviewed') and re.fullmatch('[0-9a-f]{40}',head),'Arguments')
    home=Path.home()
    env=dict(PATH=os.environ['PATH'],HOME=str(home),AWS_REGION=REGION,AWS_DEFAULT_REGION=REGION,
        AWS_EC2_METADATA_DISABLED='true',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',
        CHECKPOINT_DISABLE='1',TF_IN_AUTOMATION='true')
    def git(*args):return command(['git',*args],env,BASE)
    require(git('rev-parse','HEAD').decode().strip()==head and not git('status','--porcelain','--','.').strip(),'Checkout')
    raw=private_plan(home)
    directory=Path(tempfile.mkdtemp(prefix='.mk-ecr-',dir=home))
    print('Private work products: '+str(directory),file=sys.stderr)
    def save(name,doc):
        with (directory/name).open('x') as f:json.dump(doc,f,indent=2)
    with tempfile.TemporaryDirectory(dir='/tmp',prefix='mke-') as tmp:
        work=Path(tmp)
        for name in git('ls-files','--','*.tf','.terraform.lock.hcl').decode().splitlines():
            require('/' not in name,'Module')
            src=git('show',SOURCE+':deploy/aws/'+name)
            require(src==git('show',head+':deploy/aws/'+name),'Module drift')
            (work/name).write_bytes(src)
        path=work/'registry.tfplan'
        path.write_bytes(raw)
        creds=work/'sessions'
        isolated=dict(env,HOME=tmp,TMPDIR=tmp,AWS_CONFIG_FILE=os.devnull,AWS_SHARED_CREDENTIALS_FILE=str(creds),
                      AWS_STS_REGIONAL_ENDPOINTS='regional')
        def tf(*args):return command(['terraform',*args],isolated,work)
        def checked():
            require(hashof(path.read_bytes())==DIGEST,'Plan checksum')
            check_plan(json.loads(tf('show','-json',path.name),object_pairs_hook=unique))
            require(hashof(path.read_bytes())==DIGEST,'Plan changed')
        require(json.loads(tf('version','-json'))['terraform_version']=='1.12.2','Version')
        tf('init','-backend=false','-input=false','-lockfile=readonly','-no-color')
        checked()
        proof=dict(source=SOURCE,executor=head,account=ACCOUNT,region=REGION,planSHA256=DIGEST,
            create=NAMES,update=0,delete=0,encryption='AES256',scanOnPush=True,immutable=True,
            forceDelete=False,privatePlanMatched=True)
        if mode=='--verify':
            # Time placeholders are review-only. No window starts during verification.
            proof.update(applied=False,awsCalls=0)
            save('verified.json',proof)
            return proof
        def aws(*args,profile='mk-preview'):
            return json.loads(command(['aws',*args,'--profile',profile,'--region',REGION,'--output','json','--no-cli-pager'],
                                       env if profile=='mk-preview' else isolated,work))
        def active():
            require(role(aws('sts','get-caller-identity'))==operator,'Operator')
            stacks=aws('cloudformation','describe-stacks','--stack-name',STACK)['Stacks']
            require(len(stacks)==1 and stacks[0]['StackStatus']=='UPDATE_COMPLETE' and not stacks[0].get('RoleARN')
                and stacks[0]['StackId'].startswith(f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{STACK}/')
                and {p['ParameterKey']:p['ParameterValue'] for p in stacks[0]['Parameters']}==
                {'OperatorArn':operator,'AlertEmail':'aws-matrixkeep-staging@scalivora.com'},'Stack')
            body=aws('cloudformation','get-template','--stack-name',STACK,'--template-stage','Original')['TemplateBody']
            if isinstance(body,str):body=json.loads(body,object_pairs_hook=unique)
            last=body['Resources']['PlanBoundary']['Properties']['PolicyDocument']['Statement'][-1]
            start=last['Condition']['DateGreaterThanEquals']['aws:CurrentTime']
            t=datetime.strptime(start,'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
            require(t<=datetime.now(timezone.utc)<t+timedelta(minutes=40) and body==template(start),'Permission window')
            return start
        window=active()
        with creds.open('x') as f:
            for profile,kind in [('default','create'),('mk-state','state')]:
                c=aws('sts','assume-role','--role-arn',f'arn:aws:iam::{ACCOUNT}:role/{ROLE}',
                      '--role-session-name',session(kind),'--duration-seconds','1800')['Credentials']
                print('['+profile+']',file=f)
                for k,key in [('aws_access_key_id','AccessKeyId'),('aws_secret_access_key','SecretAccessKey'),('aws_session_token','SessionToken')]:
                    require(c[key] and not re.search(r'\s',c[key]),'Session')
                    print(k+'='+c[key],file=f)
        def ecr(*args):return aws(*args,profile='default')
        def s3(action,*args):
            return aws('s3api',action,'--bucket',BUCKET,'--expected-bucket-owner',ACCOUNT,*args,profile='mk-state')
        def guard():
            for profile,kind in [('default','create'),('mk-state','state')]:
                who=aws('sts','get-caller-identity',profile=profile)
                verify(who,'deploy',REGION)
                require(who['Arn']==f'arn:aws:sts::{ACCOUNT}:assumed-role/{ROLE}/'+session(kind),'Session mismatch')
            inspect_bucket(s3)
            check_state(s3)
            for n in NAMES:
                require(ecr('ecr','describe-repositories','--registry-id',ACCOUNT,'--repository-names',n)=={'verifiedAbsent':True},'Collision')
        guard()
        tf('init','-input=false','-lockfile=readonly','-backend-config=profile=mk-state','-no-color')
        backend(json.loads((work/'.terraform/terraform.tfstate').read_bytes()))
        checked()
        require(input('Approved IAM window only. Type APPLY '+DIGEST+' to proceed: ')=='APPLY '+DIGEST,'Cancelled')
        require(active()==window,'Window changed')
        guard()
        require(hashof(path.read_bytes())==DIGEST,'Final checksum')
        # Preserve recovery data on every ambiguous outcome. Never automatically reapply.
        save('attempt.json',dict(proof,status='OUTCOME_UNKNOWN'))
        try:
            p=subprocess.run(['terraform','apply','-input=false','-no-color','-lock=true','-lock-timeout=45s',
                              '-parallelism=2',path.name],cwd=work,env=isolated,capture_output=True)
            if p.returncode:
                (directory/'private-apply-error.log').write_bytes(p.stderr)
                raise RuntimeError('Apply incomplete')
            state_receipt(json.loads(tf('state','pull'),object_pairs_hook=unique))
            headobj=s3('head-object','--key',KEY)
            require(headobj['ServerSideEncryption']=='AES256' and headobj.get('VersionId') not in (None,'','null'),'State encryption')
            listed=s3('list-objects-v2','--prefix',KEY,'--no-paginate')
            require(listed['IsTruncated'] is False and [r['Key'] for r in listed['Contents']]==[KEY],'Lock release')
            receipt=inspect(ecr)
            proof.update(applied=True,remoteStateVerified=True,lockReleased=True,receipt=receipt)
            save('receipt.json',proof)
            (directory/'attempt.json').unlink()
            return proof
        finally:
            for file in work.glob('*.tfstate*'):
                if file.is_file():(directory/('PRIVATE-'+file.name)).write_bytes(file.read_bytes())

if __name__=='__main__':
    try:print(json.dumps(run(*sys.argv[1:]),indent=2))
    except Stop as e:
        e.payload.pop('applied',None)
        print(json.dumps(e.payload,indent=2))
        sys.exit('Stopped. If attempt.json exists, reconcile before any retry.')
    except (Exception,KeyboardInterrupt) as e:
        print('Stopped. Never retry an uncertain apply. Keep all private recovery files.',file=sys.stderr)
        if type(e) in [ValueError,RuntimeError] and e.args and e.args[0] in ('Review mismatch','No private plan matching the approved checksum','Permission window','Cancelled','Collision','Apply incomplete','Stack','Checkout','Module drift'):
            print(e.args[0],file=sys.stderr)
        sys.exit(1)
