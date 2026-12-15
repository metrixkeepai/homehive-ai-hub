"""Generate separate draft policies. No API calls. No grants applied."""
import json,re,sys
account='093466102726'
if sys.argv[1:] not in ([],[account]): raise SystemExit('Only the MatrixKeep staging member is accepted')
def arn(service,resource,region='eu-west-2'):
    return f'arn:aws:{service}:{region}:{account}:{resource}'
def allow(actions,resources,condition=None):
    s=dict(Effect='Allow',Action=actions.split(),Resource=resources)
    if condition: s['Condition']=condition
    return s
def policy(*items):return dict(Version='2012-10-17',Statement=list(items))
repo=arn('ecr','repository/mk-aws-stg/*')
cluster=arn('ecs','cluster/mk-aws-stg')
roles=[arn('iam','role/mk-aws-stg-'+kind+'-'+name,'') for kind in ['task','exec'] for name in ['web','storage','mail','connector','tick','migrate']]
prefix=f'arn:aws:s3:::mk-aws-stg-state-{account}-eu-west-2'
key=prefix+'/matrixkeep/aws-staging/core.tfstate'
state=policy(allow('s3:ListBucket',prefix,{'StringLike':{'s3:prefix':['matrixkeep/aws-staging/*']}}),
             allow('s3:GetObject s3:PutObject', [key,key+'.tflock']),allow('s3:DeleteObject',key+'.tflock'))
publish=policy(allow('ecr:GetAuthorizationToken','*'),allow('ecr:BatchCheckLayerAvailability ecr:InitiateLayerUpload ecr:UploadLayerPart ecr:CompleteLayerUpload ecr:PutImage',repo))
observe=policy(allow('logs:DescribeLogStreams logs:GetLogEvents logs:FilterLogEvents',arn('logs','log-group:/ecs/mk-aws-stg/*')),
               allow('cloudwatch:GetMetricStatistics cloudwatch:ListMetrics','*',{'StringEquals':{'aws:RequestedRegion':'eu-west-2'}}))
bedrock=policy(allow('bedrock:InvokeModel bedrock:InvokeModelWithResponseStream','arn:aws:bedrock:eu-west-2::foundation-model/amazon.nova-lite-v1:0'))
release=policy(allow('ecs:DescribeServices ecs:UpdateService',[arn('ecs','service/mk-aws-stg/mk-aws-stg-'+x) for x in ['web','storage']]),
    allow('iam:PassRole',[x for x in roles if x.endswith(('-web','-storage'))],{'StringEquals':{'iam:PassedToService':'ecs-tasks.amazonaws.com'}}))
migration=policy(allow('ecs:RunTask',arn('ecs','task-definition/mk-aws-stg-migrate:*'),{'ArnEquals':{'ecs:cluster':cluster}}),
    allow('iam:PassRole',[x for x in roles if x.endswith('-migrate')],{'StringEquals':{'iam:PassedToService':'ecs-tasks.amazonaws.com'}}))
print(json.dumps(dict(state=state,publish=publish,observe=observe,bedrockCandidateOnly=bedrock,release=release,migration=migration),indent=2))
