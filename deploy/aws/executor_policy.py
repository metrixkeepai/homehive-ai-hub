"""Render one temporary Identity Center permission set for a single reviewed CREATE."""
import json
from preview import ACCOUNT,REGION,STACK,SHA
prefix='mk-aws-stg'
name='preview-'+SHA[:16]
cs=f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:changeSet/{name}/d9a6aa35-6108-4924-beb8-710c4d8f8d65'
stack=f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{STACK}/*'
operator=f'arn:aws:iam::{ACCOUNT}:role/aws-reserved/sso.amazonaws.com/{REGION}/AWSReservedSSO_MatrixKeepStagingOperator_bf76fb0451b66513'
iam=f'arn:aws:iam::{ACCOUNT}:'
sns=f'arn:aws:sns:{REGION}:{ACCOUNT}:{prefix}-alerts'
bucket=f'arn:aws:s3:::{prefix}-state-{ACCOUNT}-{REGION}'
budget=f'arn:aws:budgets::{ACCOUNT}:budget/{prefix}-monthly'
def policy():
    out=[]
    def add(actions,scope,via=True,**conditions):
        if via:conditions['aws:CalledViaFirst']='cloudformation.amazonaws.com'
        x=dict(Effect='Allow',Action=actions.split(),Resource=scope)
        if conditions:x['Condition']={'StringEquals':conditions}
        out.append(x)
    add('cloudformation:DescribeChangeSet cloudformation:GetTemplate cloudformation:DescribeStacks cloudformation:ListStackResources cloudformation:DescribeStackEvents',stack,False)
    add('cloudformation:ExecuteChangeSet',stack,False,**{'cloudformation:ChangeSetName':[name,cs]})
    roles=[iam+'role/'+prefix+'-'+x for x in ['publish','migrate','release','deploy']]
    policies=[iam+'policy/'+prefix+'-'+x+'-boundary' for x in ['execution','task','timer','plan']]
    add('iam:CreateRole iam:TagRole iam:PutRolePolicy iam:GetRolePolicy iam:GetRole iam:ListAttachedRolePolicies iam:ListRolePolicies iam:ListRoleTags',roles)
    add('iam:CreatePolicy iam:GetPolicy iam:GetPolicyVersion iam:ListPolicyVersions iam:ListPolicyTags iam:TagPolicy',policies)
    add('iam:CreateOpenIDConnectProvider iam:GetOpenIDConnectProvider iam:TagOpenIDConnectProvider iam:ListOpenIDConnectProviderTags',iam+'oidc-provider/token.actions.githubusercontent.com')
    add('s3:CreateBucket s3:GetBucketLocation s3:ListBucket s3:GetBucketPolicy s3:PutBucketPolicy s3:GetBucketVersioning s3:PutBucketVersioning s3:GetEncryptionConfiguration s3:PutEncryptionConfiguration s3:GetBucketPublicAccessBlock s3:PutBucketPublicAccessBlock s3:GetBucketTagging s3:PutBucketTagging s3:GetBucketOwnershipControls s3:PutBucketOwnershipControls s3:GetBucketAcl s3:GetBucketCORS s3:GetBucketLogging s3:GetBucketWebsite s3:GetAccelerateConfiguration s3:GetReplicationConfiguration s3:GetLifecycleConfiguration s3:GetBucketObjectLockConfiguration s3:GetBucketRequestPayment s3:GetBucketNotification s3:GetBucketPolicyStatus',bucket)
    add('sns:CreateTopic sns:TagResource sns:ListTagsForResource sns:GetTopicAttributes sns:ListSubscriptionsByTopic',sns)
    add('sns:Subscribe',sns,**{'sns:Protocol':'email','sns:Endpoint':'aws-matrixkeep-staging@scalivora.com'})
    add('sns:GetSubscriptionAttributes','*',**{'aws:RequestedRegion':REGION})
    add('budgets:ModifyBudget budgets:ViewBudget budgets:ListTagsForResource budgets:TagResource',budget)
    return dict(Version='2012-10-17',Statement=out)
if __name__=='__main__':print(json.dumps(policy(),indent=2))
