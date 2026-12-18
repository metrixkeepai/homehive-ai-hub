"""Temporary staging executor renderer. Does not provision or modify a permission set."""
from datetime import timezone, timedelta
import json,re
ACCOUNT='093466102726'
REGION='eu-west-2'
PREFIX=f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:'
STACK=PREFIX+'stack/mk-aws-stg-bootstrap/fde48f10-f8f0-11f1-9832-0affcbc25cbf'
ROLE=f'arn:aws:iam::{ACCOUNT}:role/mk-aws-stg-publish'
KEY='cloudformation:ChangeSetName'
RELEASE='50335977929'
def utc(time):
    if time.tzinfo!=timezone.utc or time.microsecond:raise ValueError('UTC seconds required')
    return time.strftime('%Y-%m-%dT%H:%M:%SZ')

def policy(phase,run,start,arn,fresh,expiry):
    if phase not in ('open','restore') or not re.fullmatch('[1-9][0-9]{10,14}',run) or run in {
        RELEASE,'49964001365','50104977850','50197664169','50096010164','50315531876','50389845395','50377514396'}:
        raise ValueError('new publication request required')
    minute=timedelta(minutes=1)
    utc(start)
    name=f'{phase}-publish-{RELEASE}-{run}-'+start.strftime('%Y%m%d%H%M%S')
    if not re.fullmatch(re.escape(PREFIX+'changeSet/'+name+'/')+r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',arn):
        raise ValueError('change identity mismatch')
    end=start+(5 if phase=='open' else 60)*minute
    if not start-10*minute<=fresh<end or (phase=='open' and
        (fresh>=start or start+30*minute>expiry)):raise ValueError('invalid time bounds')
    cf=['cloudformation:'+x for x in ('DescribeStacks','DescribeStackEvents','DescribeChangeSet','GetTemplate','ExecuteChangeSet')]
    iam=['iam:'+x for x in ('GetRole','GetRolePolicy','ListRolePolicies','ListAttachedRolePolicies','ListRoleTags','PutRolePolicy')]
    via='cloudformation.amazonaws.com'
    rows=[dict(Sid='OnlyReviewedActions',Effect='Deny',NotAction=cf+iam+['sts:GetCallerIdentity'],Resource='*'),
          dict(Sid='OnlyBootstrap',Effect='Deny',Action=cf,NotResource=STACK),
          dict(Sid='OnlyPublisher',Effect='Deny',Action=iam,NotResource=ROLE)]
    def deny(sid,actions,key,val,op='StringNotEqualsIfExists'):
        rows.append(dict(Sid=sid,Effect='Deny',Action=actions,Resource='*',Condition={op:{key:val}}))
    for side in ['First','Last']:deny('Via'+side,iam,'aws:CalledVia'+side,via)
    deny('London',cf,'aws:RequestedRegion',REGION)
    deny('Member',cf+iam,'aws:PrincipalAccount',ACCOUNT)
    deny('FreshSession','*','aws:TokenIssueTime',utc(fresh),'DateLessThanIfExists')
    deny('NotBefore',cf+iam,'aws:CurrentTime',utc(start),'DateLessThanIfExists')
    deny('ExecutionStart',cf[-1],'aws:CurrentTime',utc(max(start,fresh)),'DateLessThanIfExists')
    deny('Deadline',cf+iam,'aws:CurrentTime',utc(start+60*minute),'DateGreaterThanEqualsIfExists')
    deny('ExecutionDeadline',cf[-1],'aws:CurrentTime',utc(end),'DateGreaterThanEqualsIfExists')
    deny('MissingName',cf[-1],KEY,'true','Null')
    deny('WrongName',cf[-1],KEY,[name,arn])
    def allow(sid,actions,resource,conditions):
        rows.append(dict(Sid=sid,Effect='Allow',Action=actions,Resource=resource,
            Condition={'StringEquals':{'aws:PrincipalAccount':ACCOUNT,**conditions}}))
    allow('Review',cf[:-1],STACK,{'aws:RequestedRegion':REGION})
    allow('Execute',cf[-1],STACK,{'aws:RequestedRegion':REGION,KEY:[name,arn]})
    allow('InPlaceUpdate',iam,ROLE,{'aws:CalledViaFirst':via,'aws:CalledViaLast':via})
    return dict(Version='2012-10-17',Statement=rows)
