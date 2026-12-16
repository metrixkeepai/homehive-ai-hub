"""Temporary owner-approved evidence collection. No CloudFormation, deployment or policy write APIs."""
import configparser, json, os, re, subprocess, sys, tempfile
from datetime import timedelta
from pathlib import Path
from registry_console_audit import ROLE
from registry_recovery import ACCOUNT, REGION, HOME, ENV, now, utc, require, state_config
from registry_probe import client, policy_check, events, Denied

AUDIT = 'MatrixKeepWindowAudit'
TARGET = f'arn:aws:iam::{ACCOUNT}:role/aws-reserved/sso.amazonaws.com/{REGION}/{ROLE}'
IAM = ['iam:GetRole','iam:ListRolePolicies','iam:ListAttachedRolePolicies','iam:GetRolePolicy']

def grant(until, trail):
    def allow(actions, resource, extra):
        return dict(Effect='Allow',Action=actions,Resource=resource,Condition={
            'DateLessThan':{'aws:CurrentTime':until},
            'StringEquals':{'aws:PrincipalAccount':ACCOUNT,**extra}})
    rules=[allow(IAM,TARGET,{})]
    if trail:
        rules.append(allow(['cloudtrail:LookupEvents'],'*',{'aws:RequestedRegion':REGION}))
    return dict(Version='2012-10-17',Statement=rules)

def collect(read, trail):
    def guarded(service,op,*args):
        if service=='iam':
            require(op in ('get-role','list-role-policies','list-attached-role-policies','get-role-policy')
                    and args[:2]==('--role-name',ROLE),'IAM scope')
        elif service=='cloudtrail':
            require(trail and op=='lookup-events' and args[:2]==('--lookup-attributes',
                'AttributeKey=Username,AttributeValue=matrixkeep-operator'),'Trail scope')
            args=(*args,'--end-time','2026-12-16T17:36:00Z')
        else:
            require((service,op)==('sts','get-caller-identity'),'Operation blocked')
        return read(service,op,*args)
    who=guarded('sts','get-caller-identity')
    require(who['Account']==ACCOUNT and re.fullmatch(
        f'arn:aws:sts::{ACCOUNT}:assumed-role/AWSReservedSSO_{AUDIT}_[a-f0-9]{{16}}/matrixkeep-operator',
        who['Arn']),'Unexpected caller')
    out=dict(account=ACCOUNT,region=REGION,role=ROLE,observedUTC=utc(now()),writes=0)
    for name,fn in [('iam',policy_check),('cloudtrail',events)]:
        if name=='cloudtrail' and not trail:continue
        try:out[name]=fn(guarded,ROLE)
        except Denied as err:out[name]=err.safe
        except Exception as err:out[name]=type(err).__name__
    return out

def main():
    os.umask(0o077)
    require(sys.argv[1:]==[],'No arguments')
    print('No permission changes will be submitted. Review the generated policy before assigning.')
    print('Default IAM only. Optional TRAIL permits reading staging account event history in London, not just this incident.')
    answer=input('Press Return for IAM only or type TRAIL to include the wider history read > ')
    require(answer in ('','TRAIL'),'Cancelled')
    trail=answer=='TRAIL'
    until=utc(now()+timedelta(hours=1))
    raw=json.dumps(grant(until,trail),indent=2)
    print(raw)
    subprocess.run(['/usr/bin/pbcopy'],input=raw.encode(),check=True)
    print('Copied to clipboard. Assign only MatrixKeepWindowAudit to matrixkeep-operator on 093466102726.')
    require(input('After provisioning type AUDIT > ')=='AUDIT' and utc(now())<until,'Cancelled or expired')
    with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
        cfg=Path(state_config(HOME,Path(tmp)))
        parser=configparser.RawConfigParser()
        parser.read(cfg)
        parser['profile mk-state']['sso_role_name']=AUDIT
        with cfg.open('w') as f:parser.write(f)
        data=collect(client('mk-state',dict(ENV,AWS_CONFIG_FILE=str(cfg))),trail)
    path=Path(tempfile.mkdtemp(prefix='mk-member-',dir=HOME))/'member-audit.json'
    path.write_text(json.dumps(data,indent=2))
    print(path.read_text())
    print(path)
    if sys.platform=='darwin':subprocess.run(['/usr/bin/open','-R',str(path)],check=False)

if __name__=='__main__':
    try:main()
    except Denied as e:sys.exit(json.dumps(e.safe))
    except Exception as e:sys.exit('Stopped safely: '+type(e).__name__)
    finally:print('If assigned, remove the MatrixKeepWindowAudit assignment only. No other role changes.')
