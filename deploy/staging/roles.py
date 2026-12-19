"""Emit an isolated IAM-only CloudFormation proposal. No provisioning API calls."""
import json,subprocess,sys
from pathlib import Path
from registry import ACCOUNT as A, REGION as R, NAMES, need
BASE=Path(__file__).resolve().parent.parent/'aws'
PREFIX='mk-aws-stg'
BUCKET=f'{PREFIX}-state-{A}-{R}'
KEY='matrixkeep/aws-staging/core.tfstate'
OBJ='arn:aws:s3:::'+BUCKET+'/'
REF='refs/heads/feature/aws-staging-native'
WORKFLOW='MatrixKeep native London staging'
ENV={k:'matrixkeep-aws-staging-'+k for k in ('publish','plan','apply','migrate','verify')}
def arn(service,key):
    return f'arn:aws:{service}:{R}:{A}:{key}'
def grant(verbs,resource,cond=None):
    row=dict(Effect='Allow',Action=verbs.split(),Resource=resource)
    if cond:row['Condition']=cond
    return row
def trust(k):
    provider='token.actions.githubusercontent.com'
    claims=dict(aud='sts.amazonaws.com',sub='repo:metrixkeepai@340979120/homehive-ai-hub@1414320559:environment:'+ENV[k],
                ref=REF,repository_id='1414320559',repository_owner_id='340979120',actor_id='96831922',
                environment=ENV[k],workflow=WORKFLOW)
    return dict(Version='2012-10-17',Statement=[dict(Effect='Allow',Action='sts:AssumeRoleWithWebIdentity',
        Principal=dict(Federated=f'arn:aws:iam::{A}:oidc-provider/{provider}'),
        Condition={'StringEquals':{provider+':'+key:value for key,value in claims.items()}})])
def doc(rows):return dict(Version='2012-10-17',Statement=rows)
def template():
    src=json.loads((BASE/'bootstrap-review.json').read_bytes())['Resources']
    config=json.loads(subprocess.check_output([sys.executable,'-B',str(BASE/'deploy-permissions.py')]))
    state=json.loads((BASE/'registry-state.json').read_bytes())['Statement']
    local={'StringEquals':{'aws:RequestedRegion':R}}
    repos=[arn('ecr','repository/'+PREFIX+'/'+n) for n in NAMES]
    read=grant('ecr:DescribeRepositories ecr:DescribeImages ecr:DescribeImageScanFindings ecr:BatchGetImage ecr:BatchCheckLayerAvailability ecr:ListTagsForResource',repos,local)
    # First release writes ONLY the repaired REST repository. All other tags are read-only.
    publish=[read,grant('ecr:GetAuthorizationToken','*',local),grant('ecr:InitiateLayerUpload ecr:UploadLayerPart ecr:CompleteLayerUpload ecr:PutImage',arn('ecr','repository/mk-aws-stg/rest'),local)]
    queues=[arn('sqs',PREFIX+'-'+k+suffix+'.fifo') for k in ['mail','connector'] for suffix in ['', '-failed']]
    zone='arn:aws:route53:::hostedzone/*'
    checks=[read,grant('acm:DescribeCertificate',arn('acm','certificate/*'),local),
         grant('sns:GetTopicAttributes sns:ListSubscriptionsByTopic',arn('sns','mk-aws-stg-alerts'),local),
         grant('sqs:GetQueueAttributes sqs:GetQueueUrl sqs:ListQueueTags',queues,local),
         grant('route53:GetHostedZone route53:ListResourceRecordSets route53:ListTagsForResource',zone),
         grant('route53:GetChange','arn:aws:route53:::change/*'),
         grant('ec2:DescribeAccountAttributes ec2:DescribeVpcEndpoints ec2:DescribePrefixLists ecs:ListTaskDefinitions ecs:ListTasks rds:DescribeDBSnapshots','*',local)]
    groups={}
    for kind,policy in config.items():
        rows=policy['Statement']
        # Existing repositories stay immutable no-ops.
        rows=[r for r in rows if not r['Action'][0].startswith('ecr:')]
        groups[kind]=rows
    reads=[s for rows in groups.values() for s in rows if all(x.split(':')[1].startswith(('Describe','Get','List')) for x in s['Action'])]
    plans=OBJ+'matrixkeep/aws-staging/reviews/*'
    private={'StringEquals':{'s3:x-amz-server-side-encryption':'AES256'}}
    schedule=arn('scheduler','schedule/mk-aws-stg/*')
    extra=[
        grant('sqs:CreateQueue sqs:TagQueue sqs:SetQueueAttributes',queues,local),
        grant('ecs:UpdateService',[arn('ecs','service/mk-aws-stg/mk-aws-stg-'+n) for n in ['storage','web']],local),
        grant('scheduler:CreateSchedule scheduler:GetSchedule scheduler:UpdateSchedule',schedule,local),
        grant('route53:CreateHostedZone','*'),
        grant('route53:ChangeTagsForResource',zone),
        grant('route53:ChangeResourceRecordSets',zone,{'ForAllValues:StringEquals':{
            'route53:ChangeResourceRecordSetsNormalizedRecordNames':['aws-staging.matrixkeep.com'],
            'route53:ChangeResourceRecordSetsRecordTypes':['A'],
            'route53:ChangeResourceRecordSetsActions':['CREATE']}}),
        grant('ec2:DescribeVpcs','*',local)]
    # Restrict DNS to the member account. No parent-zone credentials or delegation.
    plan=state+checks+reads+[grant('s3:PutObject',plans,private)]
    apply=state+checks+extra+[grant('s3:GetObjectVersion',plans),grant('s3:PutObject',OBJ+KEY,private)]
    cluster=arn('ecs','cluster/mk-aws-stg')
    tasks=arn('ecs','task/mk-aws-stg/*')
    verify=[grant('ecs:DescribeServices',[arn('ecs','service/mk-aws-stg/mk-aws-stg-'+n) for n in ['web','storage']],local),
        grant('ecs:DescribeTasks',tasks,local),grant('ecs:DescribeTaskDefinition',arn('ecs','task-definition/mk-aws-stg-*'),local),
        grant('ecs:ListTasks','*',{'ArnEquals':{'ecs:cluster':cluster}}),grant('elasticloadbalancing:DescribeTargetHealth','*',local),
        grant('scheduler:GetSchedule',schedule,local)]
    migrate=src['MigrateRole']['Properties']['Policies'][0]['PolicyDocument']['Statement']+[grant('ecs:DescribeTasks',tasks,local),
        grant('ecs:DescribeTaskDefinition',arn('ecs','task-definition/mk-aws-stg-migrate:*'),local),
        grant('rds:DescribeDBSnapshots rds:DescribeDBInstances ec2:DescribeSubnets ec2:DescribeSecurityGroups','*',local)]
    resources={}
    for k,rows in dict(publish=publish,plan=plan,apply=apply,migrate=migrate,verify=verify).items():
        name='Native'+k.title()
        props=dict(RoleName=PREFIX+'-ci-'+k,MaxSessionDuration=3600,AssumeRolePolicyDocument=trust(k),
           Policies=[dict(PolicyName='Scoped'+k.title(),PolicyDocument=doc(rows))],
           Tags=[dict(Key='Environment',Value='aws-staging'),dict(Key='Project',Value='MatrixKeep')])
        need(len(json.dumps(doc(rows),separators=(',',':')))<=10240,'IAM inline maximum '+k)
        resources[name]=dict(Type='AWS::IAM::Role',Properties=props)
        if k=='apply':
            for key,stmts in groups.items():
                need(len(json.dumps(doc(stmts),separators=(',',':')))<=6144,'managed policy size')
                resources['Apply'+key.title()]=dict(Type='AWS::IAM::ManagedPolicy',Properties=dict(PolicyDocument=doc(stmts),Roles=[{'Ref':name}]))
    return dict(AWSTemplateFormatVersion='2010-09-09',Resources=resources)
if __name__=='__main__':print(json.dumps(template(),separators=(',',':'),sort_keys=True))
