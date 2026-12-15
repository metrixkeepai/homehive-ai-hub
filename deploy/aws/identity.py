"""Check the result of a fresh STS GetCallerIdentity before accessing state or deploying."""
import json, re, sys
ACCOUNT='093466102726'
REGION='eu-west-2'
ROLES={'deploy':'mk-aws-stg-deploy','publish':'mk-aws-stg-publish','migrate':'mk-aws-stg-migrate','release':'mk-aws-stg-release','plan':'mk-aws-stg-plan'}
def verify(result, phase, region):
    role=ROLES.get(phase)
    if not role or region!=REGION or result.get('Account')!=ACCOUNT:
        raise ValueError('AWS account, region or phase rejected')
    prefix=f'arn:aws:sts::{ACCOUNT}:assumed-role/{role}/'
    if not re.fullmatch(re.escape(prefix)+r'[a-zA-Z0-9_+=,.@-]{2,64}',result.get('Arn','')):
        raise ValueError('AWS assumed role rejected')
if __name__=='__main__':
    verify(json.load(sys.stdin),sys.argv[1],sys.argv[2])
