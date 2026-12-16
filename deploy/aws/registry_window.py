"""Offline, single-plan permission review. No AWS mutation API."""
import hashlib, json, re, stat, os
from datetime import datetime, timezone, timedelta
from pathlib import Path
from registry_gate import (ACCOUNT, REGION, SHA, TEMPLATE, PREVIEW, BUCKET, KEY, LOCK, expected,
    require, state_policy, unique, locked_review, bucket)
SOURCE='1f4f1b5219de65e690bbb6ac625979e77de5a864'
DIGEST='74925dec2fdd1a5303948222fe8e18a5dd9109344a1d99ac38c54b99556eeb5b'
REPORT='c5c0886c99a084f02d68bffaf417b98f756cb9cded6acbfc6af0d5b70c4bcb0c'
TAGS=dict(Project='MatrixKeep',Environment='aws-staging',ManagedBy='Terraform',CostCentre='MK-AWS-STG')
NAMES=sorted(expected.values())
ARNS=[f'arn:aws:ecr:{REGION}:{ACCOUNT}:repository/{n}' for n in NAMES]
ROLE='mk-aws-stg-deploy'
def hashof(raw):return hashlib.sha256(raw).hexdigest()
def session(kind):return 'registry-'+kind+'-'+DIGEST[:20]
def report_bytes(raw):
    value=dict(source=SOURCE,account=ACCOUNT,region=REGION,role=ROLE,previewSHA256=PREVIEW,
        backend=BUCKET+'/'+KEY,lockDuringPlan=True,statePrefixEmpty=True,planSHA256=DIGEST,
        create=NAMES,update=0,delete=0,immutable=True,scanOnPush=True,encryption='AES256',
        forceDelete=False,applied=False)
    require(hashof(raw)==REPORT and json.loads(raw,object_pairs_hook=unique)==value,'Review mismatch')
    return value

def private_plan(home):
    report_bytes((home/f'mk-locked-registry-review-{SOURCE}.json').read_bytes())
    for d in home.glob('.mk-private-registry-*'):
        p=d/'registry.tfplan'
        if d.is_symlink() or p.is_symlink() or not p.is_file():continue
        if any(x.stat().st_uid!=os.getuid() or stat.S_IMODE(x.stat().st_mode)&0o077 for x in (d,p)):continue
        raw=p.read_bytes()
        if hashof(raw)==DIGEST:return raw
    raise ValueError('No private plan matching the approved checksum')

def check_plan(plan):
    require(locked_review(plan)==NAMES and not plan.get('action_invocations'),'Unapproved plan')
    for change in plan['resource_changes']:
        if change['mode']=='managed':
            require(not change.get('deposed') and change['change']['after']['tags_all']==TAGS,'Resource mismatch')
    require(not plan.get('prior_state',{}).get('values',{}).get('root_module',{}).get('child_modules'),'Nested state')

def utc(t):return t.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
def original():
    raw=TEMPLATE.read_bytes()
    require(hashof(raw)==SHA,'Bootstrap mismatch')
    return json.loads(raw,object_pairs_hook=unique)

def policy(start):
    begin=datetime.strptime(start,'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    stop=utc(begin+timedelta(hours=1))
    statements=state_policy()['Statement']
    statements.append(dict(Effect='Allow',Action=['s3:PutObject'],Resource=bucket+'/'+KEY,
        Condition={'StringEquals':{'s3:x-amz-server-side-encryption':'AES256'}}))
    statements.extend([dict(Effect='Allow',Action=['ecr:DescribeRepositories','ecr:ListTagsForResource'],Resource=ARNS),
        dict(Effect='Allow',Action=['ecr:CreateRepository','ecr:TagResource'],Resource=ARNS,
            Condition={'StringEquals':{'aws:RequestTag/'+k:v for k,v in TAGS.items()},
                       'ForAllValues:StringEquals':{'aws:TagKeys':sorted(TAGS)}})])
    for stmt in statements:
        kind='state' if stmt['Action'][0].startswith('s3:') else 'create'
        cond=stmt.setdefault('Condition',{})
        cond.setdefault('StringEquals',{})['aws:RequestedRegion']=REGION
        if any(x in stmt['Action'] for x in ['ecr:CreateRepository','s3:PutObject','s3:DeleteObject']):
            cond['StringLike']={'aws:userid':'*:'+session(kind)}
            cond['DateGreaterThanEquals']={'aws:CurrentTime':start}
            cond['DateLessThan']={'aws:CurrentTime':stop}
    doc=dict(Version='2012-10-17',Statement=statements)
    require(len(json.dumps(doc,separators=(',',':')))<6144,'Boundary too large')
    return doc

def template(start):
    body=original()
    r=body['Resources']
    p=r['PlanBoundary']['Properties']
    inline=r['DeployRole']['Properties']['Policies'][0]
    require(p['PolicyDocument']==inline['PolicyDocument'] and inline['PolicyName']=='PlanOnly','Policy drift')
    p['PolicyDocument']=inline['PolicyDocument']=policy(start)
    return body

def verify_changes(cs,body,target,stack_id):
    require(cs['StackId']==stack_id and cs['Status']=='CREATE_COMPLETE' and cs['ExecutionStatus']=='AVAILABLE'
        and not cs.get('RoleARN') and not cs.get('NextToken') and not cs.get('IncludeNestedStacks')
        and body==target,'Unexpected change set')
    changes=cs['Changes']
    allowed={'PlanBoundary':('AWS::IAM::ManagedPolicy','PolicyDocument'),'DeployRole':('AWS::IAM::Role','Policies')}
    require(len(changes)==2,'Expected two permission changes')
    for item in changes:
        c=item['ResourceChange']
        require(c['LogicalResourceId'] in allowed,'Unexpected resource')
        typ,prop=allowed.pop(c['LogicalResourceId'])
        require(item['Type']=='Resource' and c['ResourceType']==typ and c['Action']=='Modify'
            and c['Replacement']=='False' and c['Scope']==['Properties'] and c.get('Details')
            and all(d['Target']['Name']==prop and d['Target']['Attribute']=='Properties'
                and d['Target']['RequiresRecreation']=='Never' for d in c['Details']),'Unexpected property')
