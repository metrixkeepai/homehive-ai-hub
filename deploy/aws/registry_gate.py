"""Validate the owner preview and enforce the remote registry-only plan contract."""
import hashlib,json
from pilot_checks import unique
from preview import SHA,TEMPLATE
from identity import ACCOUNT,REGION
from registry_review import expected,review
from executor_policy import bucket

SOURCE='28447facddf371b79c503ad806561057b460f1a7'
STATUS='e3b11dbf28c1e66c82bf35ed525e3ea54bb17b9197d86dc06f8d9e95d72a4919'
PREVIEW='d326bf39410df9795b4ce208aa0a5cb978b7cbaea7316098253d66551dba2335'
BUCKET=bucket.split(':::')[1]
PREFIX='matrixkeep/aws-staging/'
KEY=PREFIX+'core.tfstate'
LOCK=KEY+'.tflock'
def require(ok,why):
    if not ok:raise ValueError(why)

def evidence(raw):
    doc=json.loads(raw,object_pairs_hook=unique)
    target=dict(source=SOURCE,count=14,statusSHA256=STATUS,templateSHA256=SHA,account=ACCOUNT,
        region=REGION,role='mk-aws-stg-deploy',stack='CREATE_COMPLETE',templateMatched=True,
        statePrefixEmpty=True,backend='temporary-local-review-only',confirmedAbsent=10,
        planSHA256=PREVIEW,repositories=sorted(expected.values()),applied=False)
    require(json.dumps(target,sort_keys=True)==json.dumps(doc,sort_keys=True),'Wrong preview')
    require(hashlib.sha256(TEMPLATE.read_bytes()).hexdigest()==SHA,'Wrong template')
    return doc

def backend(config):
    data=config['backend']
    opts=data['config']
    require(data['type']=='s3' and opts['bucket']==BUCKET and opts['key']==KEY and
        opts['allowed_account_ids']==[ACCOUNT] and opts['region']==REGION and
        opts['encrypt'] is True and opts['use_lockfile'] is True and
        opts['profile']=='mk-state','Unexpected backend')

def locked_review(plan):
    names=review(plan)
    for row in plan['resource_changes']:
        if row['mode']=='data':continue
        v=row['change']['after']
        enc=v['encryption_configuration']
        require(len(enc)==1 and enc[0]['encryption_type']=='AES256' and not enc[0].get('kms_key')
            and v['force_delete'] is False and not v.get('image_tag_mutability_exclusion_filter'),
            'Unsafe repository')
    return names

def state_policy():
    def allow(actions,resource,**extra):
        return dict(Effect='Allow',Action=actions.split(),Resource=resource,**extra)
    def arn(key):return bucket+'/'+key
    return dict(Version='2012-10-17',Statement=[
        allow('s3:ListBucket s3:GetBucketVersioning s3:GetBucketPublicAccessBlock s3:GetEncryptionConfiguration s3:GetBucketOwnershipControls s3:GetBucketPolicyStatus s3:GetBucketPolicy s3:GetBucketLocation',bucket),
        allow('s3:GetObject',[arn(KEY),arn(LOCK)]),
        allow('s3:PutObject',[arn(KEY),arn(LOCK)],Condition={'StringEquals':{'s3:x-amz-server-side-encryption':'AES256'}}),
        allow('s3:DeleteObject',arn(LOCK))])
if __name__=='__main__':print(json.dumps(state_policy(),indent=2))

def plan_args():
    return ['plan','-input=false','-lock=true','-lock-timeout=45s',
        '-target=aws_ecr_repository.component',
        '-var=alarm_topic=arn:aws:sns:eu-west-2:093466102726:mk-aws-stg-alerts',
        '-out=registry.tfplan','-no-color','-json']

def inspect_bucket(s3):
    require(s3('get-bucket-location')['LocationConstraint']==REGION,'Location')
    require(s3('get-bucket-versioning')['Status']=='Enabled','Versioning')
    require(s3('get-bucket-policy-status')['PolicyStatus']['IsPublic'] is False,'Public policy')
    require(s3('get-public-access-block')['PublicAccessBlockConfiguration']==dict(
        BlockPublicAcls=True,IgnorePublicAcls=True,BlockPublicPolicy=True,RestrictPublicBuckets=True),'Public access')
    require(s3('get-bucket-ownership-controls')['OwnershipControls']['Rules']==[dict(ObjectOwnership='BucketOwnerEnforced')],'Ownership')
    rules=s3('get-bucket-encryption')['ServerSideEncryptionConfiguration']['Rules']
    require(len(rules)==1 and rules[0]['ApplyServerSideEncryptionByDefault']['SSEAlgorithm']=='AES256','Encryption')
    statements=json.loads(s3('get-bucket-policy')['Policy'])['Statement']
    require(len(statements)==1 and statements[0]['Effect']=='Deny' and statements[0]['Principal']=='*'
        and statements[0]['Action']=='s3:*' and sorted(statements[0]['Resource'])==[bucket,bucket+'/*']
        and statements[0]['Condition']=={'Bool':{'aws:SecureTransport':'false'}},'Transport policy')

def check_state(s3):
    listing=s3('list-objects-v2','--prefix',PREFIX,'--max-keys','2','--no-paginate')
    require(listing['IsTruncated'] is False,'Truncated state listing')
    keys=[r['Key'] for r in listing.get('Contents',[])]
    require(keys in ([],[KEY]) and listing['KeyCount']==len(keys),'Unexpected state or lock')
    if not keys:return None
    head=s3('head-object','--key',KEY)
    require(head['ServerSideEncryption']=='AES256' and head.get('VersionId') not in (None,'','null'),'State protection')
    return head['VersionId']
