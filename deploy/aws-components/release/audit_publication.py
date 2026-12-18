"""Independent staging role readback. Only use an existing authorised SSO audit profile."""
import json, os, subprocess, sys, re
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from aws_read import read as aws_read
sys.path.insert(0,str(Path(__file__).resolve().parent))
import publication_review as p

def audit(read,expected):
    role=read('get-role')['Role']
    p.require(role['RoleName']==p.ROLE and role['Arn']==f'arn:aws:iam::{p.ACCOUNT}:role/{p.ROLE}'
        and role['AssumeRolePolicyDocument']==expected['AssumeRolePolicyDocument']
        and role['MaxSessionDuration']==expected['MaxSessionDuration'] and not role.get('PermissionsBoundary'),
        'Role drift')
    attached=read('list-attached-role-policies')
    names=read('list-role-policies')
    policies={item['PolicyName']:item['PolicyDocument'] for item in expected['Policies']}
    p.require(not attached.get('IsTruncated') and attached['AttachedPolicies']==[] and
        not names.get('IsTruncated') and sorted(names['PolicyNames'])==sorted(policies),'Policy set drift')
    for name,doc in policies.items():
        row=read('get-role-policy','--policy-name',name)
        p.require(row['RoleName']==p.ROLE and row['PolicyName']==name and row['PolicyDocument']==doc,'Policy drift')
    return p.digest(policies)

def main():
    mode,run,start,profile=sys.argv[1:]
    p.require(mode in ('active','restored') and re.fullmatch('[A-Za-z0-9._-]+',profile),'Invalid mode or profile')
    t=p.datetime.strptime(start,'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=p.timezone.utc)
    now=p.datetime.now(p.timezone.utc)
    if mode=='active':
        p.require(t<=now<t+p.timedelta(minutes=30),'Window inactive')
    stage='restore' if mode=='active' else 'open'
    if mode=='restored':
        # Inspect the restored baseline even after the original authorisation expires.
        p.window(t,run)
    opened=p.window(t,run)
    original=p.original()
    target=opened if mode=='active' else original
    env={k:v for k,v in os.environ.items() if k in ('PATH','HOME','LANG','TMPDIR')}
    env.update(AWS_MAX_ATTEMPTS='1',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true')
    def api(*args):
        return p.unpack(aws_read(['aws',*args,'--region',p.REGION,'--profile',profile,
            '--no-cli-pager','--output','json'],env=env,timeout=40))
    who=api('sts','get-caller-identity')
    p.require(who['Account']==p.ACCOUNT and who['Arn'].startswith('arn:aws:sts::'+p.ACCOUNT+
        ':assumed-role/AWSReservedSSO_'),'Staging SSO required')
    def read(action,*args):
        return api('iam',action,'--role-name',p.ROLE,*args)
    pin=audit(read,target['Resources']['PublishRole']['Properties'])
    # Pending previews must never suppress role verification or permit a clean result.
    print('Independent publisher IAM match',pin,file=sys.stderr)
    status,_=p.inspect(t,run,stage,None,now,restored=mode=='restored')
    print(json.dumps(dict(run=run,phase=mode,policies=pin,stack=status['stack'],template=p.digest(target),
        observed=p.utc(p.datetime.now(p.timezone.utc)),account=p.ACCOUNT)))
if __name__=='__main__':
    try:main()
    except Exception:sys.exit('STOP. Independent stack and IAM readback incomplete.')
