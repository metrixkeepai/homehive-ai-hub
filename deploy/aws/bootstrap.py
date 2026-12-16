"""Render the protected credential and state prerequisites. This script is offline."""
import json, subprocess, sys
from pathlib import Path
from identity import ACCOUNT,REGION
base=Path(__file__).resolve().parent
policies=json.loads(subprocess.check_output([sys.executable,base/'policies.py']))
root='mk-aws-stg'
bucket=f'{root}-state-{ACCOUNT}-{REGION}'
arn='arn:aws:s3:::'+bucket
trust=json.loads((base/'oidc-trust.json').read_text())
tag=[dict(Key=k,Value=v) for k,v in dict(Project='MatrixKeep',Environment='aws-staging',CostCentre='MK-AWS-STG').items()]
def resource(kind,**props):
    return dict(Type='AWS::'+kind,Properties=props,DeletionPolicy='Retain',UpdateReplacePolicy='Retain')
resources={
    'StateBucket':resource('S3::Bucket',BucketName=bucket,Tags=tag,
        VersioningConfiguration={'Status':'Enabled'},
        BucketEncryption={'ServerSideEncryptionConfiguration':[{'ServerSideEncryptionByDefault':{'SSEAlgorithm':'AES256'}}]},
        OwnershipControls={'Rules':[{'ObjectOwnership':'BucketOwnerEnforced'}]},
        PublicAccessBlockConfiguration={k:True for k in ('BlockPublicAcls','BlockPublicPolicy','IgnorePublicAcls','RestrictPublicBuckets')}),
    'StateTransport':resource('S3::BucketPolicy',Bucket={'Ref':'StateBucket'},PolicyDocument=dict(Version='2012-10-17',Statement=[
        dict(Effect='Deny',Principal='*',Action='s3:*',Resource=[arn,arn+'/*'],Condition={'Bool':{'aws:SecureTransport':'false'}})])),
    'Alerts':resource('SNS::Topic',TopicName=root+'-alerts',Tags=tag),
    'Federation':resource('IAM::OIDCProvider',Url='https://token.actions.githubusercontent.com',ClientIdList=['sts.amazonaws.com'],Tags=tag)
}

def stmt(actions,resource,**conditions):
    return dict(Effect='Allow',Action=actions.split(),Resource=resource,**conditions)
def bound(kind,statements):
    resources[kind.title()+'Boundary']=resource('IAM::ManagedPolicy',
        ManagedPolicyName=root+'-'+kind+'-boundary',PolicyDocument=dict(Version='2012-10-17',Statement=statements))
r=f'{REGION}:{ACCOUNT}:'
objects=f'arn:aws:s3:::{root}-objects-{ACCOUNT}-{REGION}'
bound('task',[stmt('s3:ListBucket s3:GetBucketLocation s3:ListBucketMultipartUploads',objects),
              stmt('s3:GetObject s3:PutObject s3:DeleteObject s3:AbortMultipartUpload s3:ListMultipartUploadParts',objects+'/*')])
bound('execution',[stmt('ecr:GetAuthorizationToken','*',Condition={'StringEquals':{'aws:RequestedRegion':REGION}}),
                   stmt('ecr:BatchCheckLayerAvailability ecr:BatchGetImage ecr:GetDownloadUrlForLayer',f'arn:aws:ecr:{r}repository/{root}/*'),
                   stmt('secretsmanager:GetSecretValue',f'arn:aws:secretsmanager:{r}secret:/{root}/*'),
                   stmt('logs:CreateLogStream logs:PutLogEvents',f'arn:aws:logs:{r}log-group:/ecs/{root}/*')])
bound('timer',[stmt('ecs:UpdateService',[f'arn:aws:ecs:{r}service/{root}/{root}-{x}' for x in ['web','storage']]),stmt('ecs:RunTask',[f'arn:aws:ecs:{r}task-definition/{root}-{x}:*' for x in ['mail','connector','tick']],
                    Condition={'ArnEquals':{'ecs:cluster':f'arn:aws:ecs:{r}cluster/{root}'}}),
               stmt('iam:PassRole',[f'arn:aws:iam::{ACCOUNT}:role/{root}-{k}-{x}' for k in ['task','exec'] for x in ['mail','connector','tick']],
                    Condition={'StringEquals':{'iam:PassedToService':'ecs-tasks.amazonaws.com'}})])
for phase,policy,environment in [('publish','publish','matrixkeep-aws-staging'),('migrate','migration','matrixkeep-aws-migrate'),('release','release','matrixkeep-aws-release')]:
    doc=json.loads(json.dumps(trust).replace(':environment:matrixkeep-aws-staging',':environment:'+environment))
    item=resource('IAM::Role',RoleName=root+'-'+phase,Tags=tag,AssumeRolePolicyDocument=doc,
        MaxSessionDuration=3600,Policies=[dict(PolicyName=root+'-'+phase,PolicyDocument=policies[policy])])
    item['DependsOn']='Federation'
    resources[phase.title()+'Role']=item
operator=r'arn:aws:iam::093466102726:role/aws-reserved/sso.amazonaws.com/eu-west-2/AWSReservedSSO_MatrixKeepStagingOperator_[0-9a-f]{16}'
params={'OperatorArn':dict(Type='String',AllowedPattern=operator),
        'AlertEmail':dict(Type='String',AllowedPattern=r'aws-matrixkeep-staging@scalivora\.com',Default='aws-matrixkeep-staging@scalivora.com')}
# The first bootstrap can only support read-only planning. No grant to execute the change set.
deploy=json.loads(subprocess.check_output([sys.executable,base/'deploy-permissions.py']))
deploy['state']=policies['state']
read=[]
for key,policy in deploy.items():
    for statement in policy['Statement']:
        allowed=[a for a in statement['Action'] if a.split(':')[1].startswith(('Get','Describe','List'))]
        if allowed:read.append(dict(statement,Action=allowed))
# Terraform backend workspace discovery. State lock writes remain forbidden in this phase.
read.append(stmt('s3:ListBucket',arn,Condition={'StringLike':{'s3:prefix':['env:/*']}}))
plan=dict(Version='2012-10-17',Statement=read)
assert len(json.dumps(plan,separators=(',',':')))<6144
bound('plan',read)
resources['DeployRole']=resource('IAM::Role',RoleName=root+'-deploy',Tags=tag,MaxSessionDuration=3600,
   AssumeRolePolicyDocument=dict(Version='2012-10-17',Statement=[
       stmt('sts:AssumeRole','*',Principal={'AWS':{'Ref':'OperatorArn'}})]),
   PermissionsBoundary={'Ref':'PlanBoundary'},Policies=[dict(PolicyName='PlanOnly',PolicyDocument=plan)])
del resources['DeployRole']['Properties']['AssumeRolePolicyDocument']['Statement'][0]['Resource']
# Keep GitHub unable to act until branch and environment enforcement are verified.
for phase in ('Publish','Migrate','Release'):
    resources[phase+'Role']['Properties']['Policies'].append(dict(PolicyName='PendingReview',
        PolicyDocument=dict(Version='2012-10-17',Statement=[dict(Effect='Deny',Action='*',Resource='*')])))
resources['Notification']=resource('SNS::Subscription',Protocol='email',Endpoint={'Ref':'AlertEmail'},TopicArn={'Ref':'Alerts'})
resources['PilotBudget']=resource('Budgets::Budget',Budget=dict(BudgetName=root+'-monthly',BudgetType='COST',
    TimeUnit='MONTHLY',BudgetLimit=dict(Amount=90,Unit='USD'),CostTypes=dict(IncludeCredit=False,IncludeRefund=False)),
    NotificationsWithSubscribers=[dict(Notification=dict(NotificationType=t,ComparisonOperator='GREATER_THAN',Threshold=n,
        ThresholdType='ABSOLUTE_VALUE'),Subscribers=[dict(SubscriptionType='EMAIL',Address={'Ref':'AlertEmail'})])
        for t,n in [('ACTUAL',45),('ACTUAL',72),('ACTUAL',90),('FORECASTED',72),('FORECASTED',90)]])

# The stack must fail before provisioning in any other account or region.
rule={'Assertions':[{'Assert':{'Fn::Equals':[{'Ref':k},v]},'AssertDescription':'Wrong staging target'}
                   for k,v in [('AWS::AccountId',ACCOUNT),('AWS::Region',REGION)]]}
print(json.dumps(dict(AWSTemplateFormatVersion='2010-09-09',Parameters=params,Rules={'Target':rule},Resources=resources),separators=(",",":")))
