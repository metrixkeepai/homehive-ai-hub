"""Read-only post-provisioning verifier. Run separately after the approved create."""
import json,sys,os
from first_plan import command,role,operator,BASE,ACCOUNT,REGION,verify,Stop
from registry_gate import expected,require

def inspect(aws):
    result={}
    for name in sorted(expected.values()):
        arn=f'arn:aws:ecr:{REGION}:{ACCOUNT}:repository/{name}'
        rows=aws('ecr','describe-repositories','--registry-id',ACCOUNT,'--repository-names',name)['repositories']
        require(len(rows)==1,'Unexpected count')
        row=rows[0]
        require(row['repositoryName']==name and row['repositoryArn']==arn and row['registryId']==ACCOUNT
            and row['repositoryUri']==f'{ACCOUNT}.dkr.ecr.{REGION}.amazonaws.com/{name}'
            and row['imageTagMutability']=='IMMUTABLE' and not row.get('imageTagMutabilityExclusionFilters')
            and row['encryptionConfiguration']==dict(encryptionType='AES256')
            and row['imageScanningConfiguration']['scanOnPush'] is True,'Repository mismatch')
        tags=aws('ecr','list-tags-for-resource','--resource-arn',arn)['tags']
        require({t['Key']:t['Value'] for t in tags}==dict(Project='MatrixKeep',ManagedBy='Terraform',
            Environment='aws-staging',CostCentre='MK-AWS-STG'),'Tags')
        result[name]='verified'
    return dict(account=ACCOUNT,region=REGION,repositories=result,immutable=True,scanOnPush=True,
        encryption='AES256',imageScanResultsVerified=False)

def main():
    env=dict(PATH=os.environ['PATH'],HOME=os.environ['HOME'],AWS_EC2_METADATA_DISABLED='true',
        AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true')
    def aws(*args):
        return json.loads(command(['aws',*args,'--region',REGION,'--output','json','--no-cli-pager'],env,BASE))
    require(role(aws('sts','get-caller-identity','--profile','mk-preview'))==operator,'Operator')
    c=aws('sts','assume-role','--role-arn',f'arn:aws:iam::{ACCOUNT}:role/mk-aws-stg-deploy',
        '--role-session-name','registry-receipt','--duration-seconds','900','--profile','mk-preview')['Credentials']
    env.update(AWS_ACCESS_KEY_ID=c['AccessKeyId'],AWS_SECRET_ACCESS_KEY=c['SecretAccessKey'],
        AWS_SESSION_TOKEN=c['SessionToken'],AWS_CONFIG_FILE=os.devnull,AWS_SHARED_CREDENTIALS_FILE=os.devnull)
    verify(aws('sts','get-caller-identity'),'deploy',REGION)
    return inspect(aws)
if __name__=='__main__':
    try:print(json.dumps(main(),indent=2))
    except Stop as exc:
        print(json.dumps(exc.payload))
        sys.exit(1)
    except Exception:sys.exit('Registry verification stopped. Do not publish.')
