"""Read-only AWS preflight. No Terraform command, lock, credential export or IAM update."""
import datetime, hashlib, json, os, re, sys, tempfile
from pathlib import Path
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "deploy/aws"))
from first_plan import BASE, command, operator, role, verify, STACK, local_preview
from registry_gate import ACCOUNT, REGION, KEY, PREFIX, BUCKET, require, unique, TEMPLATE, SHA
from registry_execute import state_receipt
from registry_receipt import inspect

stage = 'source'
def validate_snapshot(raw):
    doc = json.loads(raw, object_pairs_hook=unique)
    state_receipt(doc)
    require(type(doc['serial']) is int and doc['serial'] >= 1 and doc['lineage'], 'state metadata')
    for resource in doc['resources']:
        if resource['mode']=='data':
            continue
        require(resource['mode']=='managed', 'resource mode')
        for entry in resource['instances']:
            a=entry['attributes']
            require(a['arn']==f"arn:aws:ecr:{REGION}:{ACCOUNT}:repository/{a['name']}"
                    and a['image_tag_mutability']=='IMMUTABLE'
                    and a['image_scanning_configuration']==[{'scan_on_push':True}]
                    and a['encryption_configuration'][0]['encryption_type']=='AES256'
                    and a['force_delete'] is False, 'repository state')
    return dict(serial=doc['serial'], sha256=hashlib.sha256(raw).hexdigest())

def reconcile(sha):
    global stage
    require(re.fullmatch('[0-9a-f]{40}',sha),'commit')
    os.umask(0o077)
    env=dict(HOME=str(Path.home()), PATH=os.environ['PATH'], AWS_REGION=REGION,
             AWS_DEFAULT_REGION=REGION, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',
             AWS_EC2_METADATA_DISABLED='true',AWS_MAX_ATTEMPTS='1',AWS_CLI_AUTO_PROMPT='off')
    def git(*args):
        return command(['git',*args],env,BASE).decode().strip()
    require(git('rev-parse','HEAD')==sha and not git('status','--porcelain','--','..'),'source')
    local_preview((BASE/'foundation.tf').read_bytes())
    require(hashlib.sha256(TEMPLATE.read_bytes()).hexdigest()==SHA,'template')
    def api(service,action,*args,preview=False):
        global stage
        stage=service+'/'+action
        opts=['--profile','mk-preview'] if preview else []
        v=command(['aws',service,action,*args,*opts,'--region',REGION,'--output','json',
                   '--no-cli-pager','--cli-connect-timeout','10','--cli-read-timeout','30'],env,BASE)
        return json.loads(v,object_pairs_hook=unique)

    require(role(api('sts','get-caller-identity',preview=True))==operator,'operator')
    def stack():
        def cf(op,*extra):
            return api('cloudformation',op,'--stack-name',STACK,*extra,preview=True)
        row,=cf('describe-stacks')['Stacks']
        require(row['StackId'].startswith(f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{STACK}/')
                and row['StackStatus']=='UPDATE_COMPLETE' and not row.get('RoleARN')
                and {p['ParameterKey']:p['ParameterValue'] for p in row['Parameters']}==
                {'OperatorArn':operator,'AlertEmail':'aws-matrixkeep-staging@scalivora.com'},'stack')
        raw=cf('get-template','--template-stage','Original')['TemplateBody']
        require((json.loads(raw,object_pairs_hook=unique) if isinstance(raw,str) else raw)
                ==json.loads(TEMPLATE.read_bytes(),object_pairs_hook=unique),'template drift')
        require(not cf('list-change-sets')['Summaries'],'pending changes')
        return row['StackId'],row['LastUpdatedTime']
    initial=stack()
    session='infra-read-'+sha[:12]
    policy=dict(Version='2012-10-17',Statement=[
        dict(Effect='Allow',Action=['ec2:DescribeAvailabilityZones','ec2:DescribeVpcs','rds:DescribeDBEngineVersions'],
             Resource='*',Condition={'StringEquals':{'aws:RequestedRegion':REGION}}),
        dict(Effect='Allow',Action=['ecr:DescribeRepositories','ecr:ListTagsForResource'],
             Resource=f'arn:aws:ecr:{REGION}:{ACCOUNT}:repository/mk-aws-stg/*'),
        dict(Effect='Allow',Action='s3:ListBucket',Resource='arn:aws:s3:::'+BUCKET,
             Condition={'StringEquals':{'s3:prefix':PREFIX}}),
        dict(Effect='Allow',Action='s3:GetObject',Resource='arn:aws:s3:::'+BUCKET+'/'+KEY)])
    c=api('sts','assume-role','--policy',json.dumps(policy,separators=(',',':')),'--role-arn',f'arn:aws:iam::{ACCOUNT}:role/mk-aws-stg-deploy',
          '--role-session-name',session,'--duration-seconds','900',preview=True)['Credentials']
    clean=env
    env=dict(env,AWS_CONFIG_FILE=os.devnull,AWS_SHARED_CREDENTIALS_FILE=os.devnull,
             AWS_ACCESS_KEY_ID=c['AccessKeyId'],AWS_SECRET_ACCESS_KEY=c['SecretAccessKey'],
             AWS_SESSION_TOKEN=c['SessionToken'])
    who=api('sts','get-caller-identity')
    verify(who,'deploy',REGION)
    require(who['Arn'].endswith('/'+session),'session')
    def s3(op,*args):
        return api('s3api',op,'--bucket',BUCKET,'--expected-bucket-owner',ACCOUNT,*args)
    def snapshot():
        items=s3('list-objects-v2','--prefix',PREFIX,'--max-keys','2','--no-paginate')
        require(items['IsTruncated'] is False and items['KeyCount']==1 and
                [x['Key'] for x in items['Contents']]==[KEY],'state prefix or lock')
        h=s3('head-object','--key',KEY)
        require(h['ServerSideEncryption']=='AES256' and h.get('VersionId') not in (None,'','null')
                and 0<h['ContentLength']<=4194304,'state object')
        return h['VersionId'],h['ETag']
    version,etag=snapshot()
    with tempfile.TemporaryDirectory(prefix='mk-snapshot-',dir='/tmp') as tmp:
        path=Path(tmp)/'state'
        read=s3('get-object','--key',KEY,'--if-match',etag,str(path))
        require(read['VersionId']==version and read['ETag']==etag,'state changed')
        stage='validate registry-only state'
        state=validate_snapshot(path.read_bytes())
    result=inspect(api)
    zones=api('ec2','describe-availability-zones','--filters','Name=state,Values=available',
              'Name=zone-type,Values=availability-zone')['AvailabilityZones']
    require(len({z['ZoneId'] for z in zones if z['RegionName']==REGION})>=2,'zones')
    require(not api('ec2','describe-vpcs','--filters','Name=tag:Name,Values=mk-aws-stg')['Vpcs'],'existing VPC')
    versions=api('rds','describe-db-engine-versions','--engine','postgres',
                 '--query',"DBEngineVersions[?starts_with(EngineVersion, '17.')].EngineVersion")
    require(versions and all(v.startswith('17.') for v in versions),'PostgreSQL availability')
    require(snapshot()==(version,etag),'checkpoint moved')
    env=clean
    require(stack()==initial,'stack moved')
    result.update(commit=sha,observedUTC=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                  state=state,versionSHA256=hashlib.sha256(version.encode()).hexdigest(),
                  stackTemplateSHA256=SHA,stackStatus='UPDATE_COMPLETE',lockObserved=False,
                  terraformPlanGenerated=False,publishAuthorized=False,applyAuthorized=False,
                  scope='Point-in-time read only. Recheck under native backend lock during full plan.')
    return result

if __name__=='__main__':
    try:
        print(json.dumps(reconcile(sys.argv[1]),indent=2))
    except Exception:
        print(json.dumps(dict(status='STOPPED',stage=stage,terraformPlanGenerated=False,
                              advice='Check existing SSO and resource drift. No writes issued.')))
        sys.exit(1)
