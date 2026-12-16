"""Print separate candidate IAM policies for a reviewed, create-only staging rollout.
No API calls. Generated permissions require plan and Access Analyzer review before attachment.
"""
import json,sys
from identity import ACCOUNT as account,REGION
p='mk-aws-stg'
def arn(s,r):
    return f"arn:aws:{s}:{'' if s=='iam' else REGION}:{account}:{r}"
def grant(actions,scope,condition=None):
    out=dict(Effect='Allow',Action=actions.split(),Resource=scope)
    if condition:out['Condition']=condition
    return out
def doc(*stmts):return dict(Version='2012-10-17',Statement=list(stmts))
region={'StringEquals':{'aws:RequestedRegion':REGION}}
create={'StringEquals':{'aws:RequestedRegion':REGION,'aws:RequestTag/Project':'MatrixKeep','aws:RequestTag/Environment':'aws-staging'}}
managed={'StringEquals':{'aws:RequestedRegion':REGION,'aws:ResourceTag/Project':'MatrixKeep','aws:ResourceTag/Environment':'aws-staging'}}
bucket=f'arn:aws:s3:::{p}-objects-{account}-{REGION}'
taskroles=[arn('iam',f'role/{p}-{t}-{k}') for t in ('task','exec') for k in ('web','storage','connector','mail','migrate','tick')]
timers=[arn('iam',f'role/{p}-timer-{k}') for k in ('connector','mail','tick','clock')]
def passed(roles,service):return grant('iam:PassRole',roles,{'StringEquals':{'iam:PassedToService':service}})
out={
 'runtimeRoles':doc(
 grant('iam:GetRole iam:ListAttachedRolePolicies iam:ListRolePolicies iam:GetRolePolicy iam:ListInstanceProfilesForRole',taskroles+timers),
 *[grant('iam:CreateRole',targets,{'ArnEquals':{'iam:PermissionsBoundary':arn('iam',f'policy/{p}-{kind}-boundary')}})
   for kind,targets in [('task',[x for x in taskroles if '-task-' in x]),('execution',[x for x in taskroles if '-exec-' in x]),('timer',timers)]],
 grant('iam:TagRole iam:PutRolePolicy',taskroles+timers),
 passed(taskroles,'ecs-tasks.amazonaws.com'),passed(timers,'scheduler.amazonaws.com')),
 'network':doc(
 grant('ec2:DescribeVpcs ec2:DescribeVpcAttribute ec2:DescribeAvailabilityZones ec2:DescribeSubnets ec2:DescribeSecurityGroups ec2:DescribeRouteTables ec2:DescribeInternetGateways ec2:DescribeSecurityGroupRules ec2:DescribeNetworkInterfaces ec2:DescribeTags','*',region),
 grant('ec2:CreateVpc ec2:CreateSubnet ec2:CreateInternetGateway ec2:CreateRouteTable ec2:CreateSecurityGroup ec2:CreateTags',arn('ec2','*'),create),
 grant('ec2:AttachInternetGateway ec2:AssociateRouteTable ec2:CreateRoute ec2:ModifyVpcAttribute ec2:ModifySubnetAttribute ec2:AuthorizeSecurityGroupIngress ec2:AuthorizeSecurityGroupEgress ec2:RevokeSecurityGroupEgress',arn('ec2','*'),managed)),
 'data':doc(
 grant('s3:CreateBucket s3:ListBucket s3:GetBucketLocation s3:GetBucketPolicy s3:GetBucketPublicAccessBlock s3:PutBucketPublicAccessBlock s3:GetEncryptionConfiguration s3:PutEncryptionConfiguration s3:PutBucketPolicy s3:GetBucketVersioning s3:PutBucketVersioning s3:PutBucketTagging s3:GetBucketTagging s3:GetBucketAcl s3:GetBucketOwnershipControls s3:GetBucketCORS s3:GetBucketLogging s3:GetBucketWebsite s3:GetAccelerateConfiguration s3:GetReplicationConfiguration s3:GetLifecycleConfiguration s3:GetBucketObjectLockConfiguration s3:GetBucketRequestPayment',bucket,region),
 grant('rds:DescribeDBInstances rds:DescribeDBParameterGroups rds:DescribeDBParameters rds:DescribeDBSubnetGroups rds:DescribeDBEngineVersions','*',region),
 grant('rds:CreateDBInstance rds:CreateDBSubnetGroup rds:CreateDBParameterGroup rds:ModifyDBParameterGroup rds:AddTagsToResource rds:ListTagsForResource',[arn('rds',f'{k}:{p}*') for k in ('db','pg','subgrp')],region),
 grant('secretsmanager:CreateSecret secretsmanager:TagResource secretsmanager:DescribeSecret secretsmanager:GetResourcePolicy',arn('secretsmanager',f'secret:/{p}/*'),region)),
 'compute':doc(
 grant('ecr:CreateRepository ecr:DescribeRepositories ecr:ListTagsForResource ecr:TagResource ecr:PutImageScanningConfiguration',arn('ecr',f'repository/{p}/*'),region),
 grant('ecs:CreateCluster ecs:CreateService ecs:RegisterTaskDefinition','*',create),
 grant('ecs:DescribeClusters ecs:DescribeServices ecs:DescribeTaskDefinition ecs:ListTagsForResource ecs:TagResource',[arn('ecs',f'{x}/{p}*') for x in ['cluster','service','task-definition']],region),
 grant('scheduler:CreateScheduleGroup scheduler:CreateSchedule scheduler:UpdateSchedule scheduler:GetScheduleGroup scheduler:GetSchedule scheduler:TagResource scheduler:ListTagsForResource',[arn('scheduler',f'{k}/{p}*') for k in ('schedule','schedule-group')],region),
 grant('logs:CreateLogGroup logs:PutRetentionPolicy logs:TagResource logs:ListTagsForResource',arn('logs',f'log-group:/ecs/{p}/*'),region),
 grant('cloudwatch:PutMetricAlarm cloudwatch:TagResource cloudwatch:ListTagsForResource',arn('cloudwatch',f'alarm:{p}-*'),region),
 grant('cloudwatch:DescribeAlarms logs:DescribeLogGroups','*',region)),
 'alb':doc(
 grant('elasticloadbalancing:DescribeLoadBalancers elasticloadbalancing:DescribeTags elasticloadbalancing:DescribeLoadBalancerAttributes elasticloadbalancing:DescribeListeners elasticloadbalancing:DescribeRules elasticloadbalancing:DescribeTargetGroups elasticloadbalancing:DescribeTargetGroupAttributes','*',region),
 grant('elasticloadbalancing:CreateLoadBalancer elasticloadbalancing:ModifyLoadBalancerAttributes elasticloadbalancing:CreateTargetGroup elasticloadbalancing:ModifyTargetGroupAttributes elasticloadbalancing:CreateListener elasticloadbalancing:CreateRule elasticloadbalancing:AddTags',[arn('elasticloadbalancing',k+p+'*') for k in ['loadbalancer/app/','targetgroup/','listener/app/','listener-rule/app/']],region))}
print(json.dumps(out,indent=2))
