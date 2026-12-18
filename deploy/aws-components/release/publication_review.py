"""Review only, never creates or executes a change set. Only STS and CloudFormation reads."""
import argparse, hashlib, json, os, re, subprocess, sys
from datetime import datetime, timezone, timedelta
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from aws_read import read as aws_read
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'aws'))
from publish_review import preview, original, require, REGION, ACCOUNT, ARNS, utc
from preview import STACK, role
from executor_policy import operator
from pilot_checks import unique

EXPIRY=datetime(2026,12,19,13,11,tzinfo=timezone.utc)
RELEASE='50335977929'
ROLE='mk-aws-stg-publish'
PREFIX=f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:'
UUID=r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}'
PARAMS={'OperatorArn':operator,'AlertEmail':'aws-matrixkeep-staging@scalivora.com'}
def raw(obj):
    return json.dumps(obj,separators=(',',':'),sort_keys=True,allow_nan=False).encode()
def digest(obj):
    return hashlib.sha256(raw(obj)).hexdigest()
def unpack(data):
    return json.loads(data,object_pairs_hook=unique)
def window(start,run):
    require(re.fullmatch('[1-9][0-9]{7,15}',run) and run not in (RELEASE,'50096010164'),'Fresh publication run required')
    require(start+timedelta(minutes=30)<=EXPIRY,'Window exceeds evidence validity')
    source=original()
    target=preview(start)
    props=target['Resources']['PublishRole']['Properties']
    prior=source['Resources']['PublishRole']['Properties']['Policies']
    grant=props.pop('Policies')[0]['PolicyDocument']
    token,uploads=grant['Statement']
    require(token['Action']==['ecr:GetAuthorizationToken'] and uploads['Resource']==ARNS,'Grant scope')
    # Direct signed API calls need neither Docker login nor tag administration.
    grant['Statement']=[uploads]
    uploads['Action'].remove('ecr:ListTagsForResource')
    # Keep BOTH names. Even if CloudFormation applies the guard before the grant or
    # restores the broad grant before the guard, no intermediate broader access.
    session='*:mk-publish-'+run
    for stmt in grant['Statement']:
        stmt['Condition']['StringLike']={'aws:userid':session}
    denies=[dict(Effect='Deny',NotAction=uploads['Action'],Resource='*'),
            dict(Effect='Deny',Action=uploads['Action'],NotResource=ARNS)]
    for op,key,value in [('DateLessThan','aws:CurrentTime',utc(start)),
                         ('DateGreaterThanEquals','aws:CurrentTime',utc(start+timedelta(minutes=30))),
                         ('StringNotEquals','aws:RequestedRegion',REGION),
                         ('StringNotEquals','aws:PrincipalAccount',ACCOUNT),
                         ('StringNotLike','aws:userid',session)]:
        denies.append(dict(Effect='Deny',Action='*',Resource='*',Condition={op:{key:value}}))
    guard=dict(Version='2012-10-17',Statement=denies)
    require([p['PolicyName'] for p in prior]==[ROLE,'PendingReview'] and
            len(raw(grant))+len(raw(guard))<10240,'Unexpected IAM policy layout')
    props['Policies']=prior
    require(target==source,'Unrelated template changes')
    props['Policies']=[dict(PolicyName=ROLE,PolicyDocument=grant),
                       dict(PolicyName='PendingReview',PolicyDocument=guard)]
    return target

def params(row):
    require(len(row['Parameters'])==len(PARAMS) and
            {p['ParameterKey']:p['ParameterValue'] for p in row['Parameters']}==PARAMS,'Stack parameters')
def name(direction,start,run):
    return f'{direction}-publish-{RELEASE}-{run}-'+start.strftime('%Y%m%d%H%M%S')
def validate(cs,body,stack,change,expected,target):
    params(cs)
    require(cs['StackId']==stack['StackId'] and cs['StackName']==STACK and cs['ChangeSetId']==change
        and cs['ChangeSetName']==expected and cs['Status']=='CREATE_COMPLETE'
        and cs['ExecutionStatus']=='AVAILABLE' and not cs.get('RoleARN') and not cs.get('NextToken')
        and not cs.get('IncludeNestedStacks') and not cs.get('ParentChangeSetId')
        and cs.get('Capabilities')==['CAPABILITY_NAMED_IAM']
        and all(cs.get(k) == stack.get(k) or (not cs.get(k) and not stack.get(k))
                for k in ['Tags','NotificationARNs','RollbackConfiguration'])
        and body==target,'Change set identity, metadata or template mismatch')
    item,=cs['Changes']
    c=item['ResourceChange']
    require(item['Type']=='Resource' and c['LogicalResourceId']=='PublishRole' and c['PhysicalResourceId']==ROLE
        and c['ResourceType']=='AWS::IAM::Role' and c['Action']=='Modify'
        and c['Replacement']=='False' and c['Scope']==['Properties'] and c['Details']
        and all(d['Target']['Name']=='Policies' and d['Target']['Attribute']=='Properties'
                and d['Target']['RequiresRecreation']=='Never' for d in c['Details']),'Outside PublishRole.Policies')

def aws(service,action,*args):
    require((service,action) in [('sts','get-caller-identity')]+[('cloudformation',a) for a in
        ('describe-stacks','list-change-sets','get-template','describe-change-set')],'Read API only')
    env={k:v for k,v in os.environ.items() if k in ('PATH','HOME','LANG','TMPDIR')}
    env.update(AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true',AWS_MAX_ATTEMPTS='1')
    return unpack(aws_read(['aws',service,action,*args,'--profile','mk-preview',
        '--region',REGION,'--output','json','--no-cli-pager'],env=env,timeout=45))
from recovery_executor import STACK as EXACT_STACK, policy as executor_policy
HISTORY={
    PREFIX+'changeSet/open-publish-49964001365-50104977850-20261218001500/a896ea52-b3ad-4bd9-b858-c65f5fc04e20':'17eb6e14418a7a98f8f9cc76f7617f061337ce6721fdbf8b08feb6e3fb2f4eb2',
    PREFIX+'changeSet/open-publish-49964001365-50104977850-20261218030000/46b9fd42-7d56-4b03-bbce-f3427ff87770':'cc04678855dba543c030bba6e62419bd4d0dc20f3abf99de80900095ba6432bc',
    PREFIX+'changeSet/open-publish-49964001365-50315531876-20261218154000/05fec3d8-f516-4092-9917-d57f8e5f7861':'7c2c972b4c43e95285f4e06048aa4341ce3620ea71d78f54ceada6117891426b'}
def history(cf,template,stack,change,now,preflight,archive):
    def inventory():
        listing=cf('list-change-sets')
        require(not listing.get('NextToken'),'Incomplete list')
        pending=set()
        for s in listing['Summaries']:
            arn=s['ChangeSetId']
            if s['Status']=='DELETE_COMPLETE' or s.get('ExecutionStatus')=='EXECUTE_COMPLETE':
                require(arn!=change and (arn not in HISTORY or (not preflight and s['Status']=='DELETE_COMPLETE' and s.get('ExecutionStatus')!='EXECUTE_COMPLETE')),'Prior preview no longer intact')
                continue
            require(arn not in pending and s['Status']=='CREATE_COMPLETE' and s['ExecutionStatus']=='AVAILABLE','Invalid preview')
            pending.add(arn)
        return pending
    expected=({change} if change else set()) | (set(HISTORY) if preflight else set())
    require(inventory()==expected,'Pending inventory changed')
    if preflight:
        for arn,pin in HISTORY.items():
            label=arn.split('/')[1]
            _,_,_,run,stamp=label.split('-')
            start=datetime.strptime(stamp,'%Y%m%d%H%M%S').replace(tzinfo=timezone.utc)
            body=window(start,run)
            require(now>=start+timedelta(minutes=30) and digest(body)==pin,'Historical scope')
            args=['--change-set-name',arn]
            detail=cf('describe-change-set',*args)
            live=template(*args)
            validate(detail,live,stack,arn,label,body)
            if archive is not None:
                archive[arn]=dict(description=detail,template=live)
        require(inventory()==expected,'Preview changed during review')
    return dict(HISTORY) if preflight else {}

def inspect(start,run,direction,change,now,restored=False,archive=None):
    require(role(aws('sts','get-caller-identity'))==operator,'Unexpected operator')
    opened=window(start,run)
    if restored: require(direction=='open' and not change,'Only baseline readback')
    if direction=='open' and not restored:
        require(now<start+timedelta(minutes=30) and now<EXPIRY,'Expired window')
    source,target=(original(),opened) if direction=='open' else (opened,original())
    expected=name(direction,start,run)
    def cf(op,*args):
        return aws('cloudformation',op,'--stack-name',stack_id,*args)
    stack_id=STACK
    stack,=cf('describe-stacks')['Stacks']
    stack_id=stack['StackId']
    require(stack_id==EXACT_STACK and stack['StackName']==STACK
        and stack['StackStatus']=='UPDATE_COMPLETE' and not stack.get('RoleARN'),'Unexpected stack')
    params(stack)
    def template(*args):
        body=cf('get-template','--template-stage','Original',*args)['TemplateBody']
        return unpack(body) if isinstance(body,str) else body
    require(template()==source,'Live template differs from reviewed source')
    archived=history(cf,template,stack,change,now,direction=='open' and not restored,archive)
    if change:
        require(re.fullmatch(PREFIX+'changeSet/'+expected+'/'+UUID,change),'Change ARN mismatch')
        cs=cf('describe-change-set','--change-set-name',change)
        validate(cs,template('--change-set-name',change),stack,change,expected,target)
    return dict(historicalPreviews=archived,stack=stack_id,expectedName=expected,change=change,sourceSHA256=digest(source),
                targetSHA256=digest(target),release=RELEASE,run=run,session='mk-publish-'+run,
                start=utc(start),end=utc(start+timedelta(minutes=30)),authorized=False),opened

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('mode',choices=['prepare','review'])
    ap.add_argument('--start',required=True)
    ap.add_argument('--run',required=True)
    ap.add_argument('--direction',choices=['open','restore'],default='open')
    ap.add_argument('--change')
    ap.add_argument('--out',type=Path)
    a=ap.parse_args()
    require((a.mode=='review' and a.change and not a.out) or
            (a.mode=='prepare' and not a.change and a.out),'Use --out only for prepare, --change only for review')
    start=datetime.strptime(a.start,'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    require(utc(start)==a.start,'Exact UTC format')
    report,opened=inspect(start,a.run,a.direction,a.change,datetime.now(timezone.utc))
    if a.mode=='review':
        fresh=start-timedelta(minutes=5) if a.direction=='open' else datetime.now(timezone.utc).replace(microsecond=0)
        require(datetime.now(timezone.utc)<start+timedelta(minutes=5 if a.direction=='open' else 60),'Expired executor')
        policy=executor_policy(a.direction,a.run,start,a.change,fresh,EXPIRY)
        report.update(executorPolicy=policy,executorSHA256=digest(policy),freshSessionUTC=utc(fresh))
    if a.mode=='prepare':
        os.umask(0o077)
        a.out.mkdir(mode=0o700)
        for f,doc in [('open',opened),('restore',original()),('review',report)]:
            with (a.out/(f+'.json')).open('xb') as dest:dest.write(raw(doc))
    print(raw(report).decode())
if __name__=='__main__':
    try:main()
    except Exception as exc:
        sys.exit('STOP. '+(str(exc) if type(exc)==ValueError and len(str(exc))<90 and not exc.__context__ else 'Review incomplete')+'. No change authorised.')
