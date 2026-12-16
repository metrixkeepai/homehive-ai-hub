"""Offline only. Produce a review diff for PublishRole. Never call AWS or modify the original."""
from datetime import datetime, timezone, timedelta
import json, sys
from registry_window import original, ARNS, REGION, ACCOUNT, require, utc

def preview(start):
    require(start.tzinfo == timezone.utc and start.microsecond==0,'Second-aligned UTC required')
    stack=original()
    role=stack['Resources']['PublishRole']['Properties']
    require(role['RoleName']=='mk-aws-stg-publish' and len(ARNS)==len(set(ARNS))==10,'Unexpected targets')
    trust=role['AssumeRolePolicyDocument']['Statement']
    require(len(trust)==1 and trust[0]['Condition']['StringEquals']=={
        'token.actions.githubusercontent.com:aud':'sts.amazonaws.com',
        'token.actions.githubusercontent.com:sub':'repo:metrixkeepai@340979120/homehive-ai-hub@1414320559:environment:matrixkeep-aws-staging'
    }, 'Unreviewed OIDC subject')
    require(role['Policies'][1]['PolicyName']=='PendingReview','Missing review barrier')
    end=start+timedelta(minutes=30)
    bounds={'DateGreaterThanEquals':{'aws:CurrentTime':utc(start)},'DateLessThan':{'aws:CurrentTime':utc(end)},
            'StringEquals':{'aws:RequestedRegion':REGION,'aws:PrincipalAccount':ACCOUNT}}
    def rule(actions,resources):
        return dict(Effect='Allow',Action=actions.split(),Resource=resources,Condition=bounds)
    rows=[rule('ecr:GetAuthorizationToken','*'),
          rule('ecr:BatchCheckLayerAvailability ecr:InitiateLayerUpload ecr:UploadLayerPart ecr:CompleteLayerUpload ecr:PutImage ecr:DescribeImages ecr:DescribeImageScanFindings ecr:DescribeRepositories ecr:ListTagsForResource',ARNS)]
    role['Policies']=[dict(PolicyName='RegistryPublishOnly',PolicyDocument=dict(Version='2012-10-17',Statement=rows))]
    return stack

if __name__=='__main__':
    if len(sys.argv)!=2:sys.exit('Review only. Supply an explicit UTC start YYYY-MM-DDTHH:MM:SSZ')
    start=datetime.strptime(sys.argv[1],'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    print(json.dumps(preview(start),indent=2))
