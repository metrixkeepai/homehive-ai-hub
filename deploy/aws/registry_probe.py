"""Read-only registry window investigation. No plan, role change or stack mutation."""
import configparser, json, os, re, subprocess, sys, tempfile
from pathlib import Path
from urllib.parse import unquote
from registry_recovery import (ACCOUNT, REGION, STACK, STACK_ID, EXPIRED, ENV, HOME, BASE,
                              normal, access, require, now, utc, state_config, unique)
from safe_diagnostics import classify

NAME = EXPIRED.split('/')[-2]
EXPIRY = '2026-12-16T18:25:21Z'
FORMS = {
    'name+stackName': (NAME, STACK),
    'name+stackArn': (NAME, STACK_ID),
    'arnOnly': (EXPIRED, None),
    'arn+stackName': (EXPIRED, STACK),
    'arn+stackArn': (EXPIRED, STACK_ID),
}
READ = {('sts','get-caller-identity'), ('cloudformation','describe-change-set'),
        ('iam','get-role'), ('iam','list-role-policies'), ('iam','get-role-policy'),
        ('iam','list-attached-role-policies'), ('cloudtrail','lookup-events')}
WINDOW = 'AWSReservedSSO_MatrixKeepRegistryWindow_'
def resource(text):
    for val in [STACK_ID, STACK_ID.rsplit('/',1)[0]+'/*',EXPIRED, STACK, '*']:
        if re.search(r'resource:?\s+["\x27]?'+re.escape(val)+r'(?=["\x27\s,]|$)',text):
            return val
    match=re.search(r'resource:?\s+["\x27]?(arn:aws:cloudformation:eu-west-2:093466102726:(?:stack/mk-aws-stg-bootstrap/|changeSet/open-registry-74925dec2fdd-20261216155621/)[0-9a-f*-]{1,36})(?=["\x27\s,]|$)',text)
    return match[1] if match else 'not identified'

class Denied(Exception):
    def __init__(self, text):
        d = classify(text)
        self.safe = dict(status='ERROR',category=d['category'],codes=d['codes'],
                         fingerprint=d['fingerprint'],resource=resource(text))
        super().__init__(d['category'])

def client(profile, env):
    def read(service, op, *args):
        require((service,op) in READ, 'Read only')
        p = subprocess.run(['aws',service,op,*args,'--region',REGION,'--profile',profile,
            '--no-cli-pager','--output','json','--cli-connect-timeout','5','--cli-read-timeout','12'],
            cwd=BASE,env=dict(env,AWS_MAX_ATTEMPTS='1'),capture_output=True,timeout=30)
        if p.returncode:
            raise Denied(p.stderr.decode('utf8','replace'))
        return json.loads(p.stdout,object_pairs_hook=unique)
    return read

def identify(read, wanted):
    who = read('sts','get-caller-identity')
    prefix = f'arn:aws:sts::{ACCOUNT}:assumed-role/'
    require(who['Account']==ACCOUNT and who['Arn'].startswith(prefix),'Account mismatch')
    role, session = who['Arn'][len(prefix):].split('/')
    require(re.fullmatch(re.escape(wanted)+r'[a-f0-9]{16}',role),'Role mismatch')
    if wanted == WINDOW:
        require(session=='matrixkeep-operator','Session mismatch')
    return role

def run_forms(read):
    result = {}
    for label,(cs,stack) in FORMS.items():
        opts = ['--stack-name',stack] if stack else []
        try:
            row = read('cloudformation','describe-change-set','--change-set-name',cs,*opts)
            require(row['StackId']==STACK_ID and row['ChangeSetId']==EXPIRED and
                    row['ChangeSetName']==NAME and row['StackName']==STACK and
                    row['Status']=='CREATE_COMPLETE' and row['ExecutionStatus']=='AVAILABLE',
                    'Unexpected identity or status')
            result[label] = {'status':'MATCH'}
        except Denied as e:
            result[label] = e.safe
    return result

def policy_check(read, role):
    def iam(op,*args):
        return read('iam',op,'--role-name',role,*args)
    row = iam('get-role')['Role']
    expected = f'arn:aws:iam::{ACCOUNT}:role/aws-reserved/sso.amazonaws.com/{REGION}/'+role
    require(row['Arn']==expected,'Role path mismatch')
    names = iam('list-role-policies')['PolicyNames']
    attached = iam('list-attached-role-policies')['AttachedPolicies']
    out = dict(inlineCount=len(names),attachedCount=len(attached),boundary=bool(row.get('PermissionsBoundary')))
    if len(names)==1:
        doc = iam('get-role-policy','--policy-name',names[0])['PolicyDocument']
        if isinstance(doc,str):
            doc = json.loads(unquote(doc),object_pairs_hook=unique)
        out['matchesInstalledRecovery'] = normal(doc)==normal(access(True,EXPIRY))
        statements = doc['Statement']
        if isinstance(statements,dict): statements=[statements]
        out['exactCloudFormationStatement'] = any(normal(s)==normal(access(True,EXPIRY)['Statement'][-1])
                                                     for s in statements)
    return out

def events(read,role):
    rows = read('cloudtrail','lookup-events','--lookup-attributes',
                'AttributeKey=Username,AttributeValue=matrixkeep-operator',
                '--start-time','2026-12-16T15:56:21Z','--max-items','150')
    found = []
    for item in rows['Events']:
        ev = json.loads(item['CloudTrailEvent'])
        if (ev.get('recipientAccountId')!=ACCOUNT or ev.get('awsRegion')!=REGION or
            ev.get('eventSource')!='cloudformation.amazonaws.com' or
            ev.get('eventName') not in ('DescribeChangeSet','ExecuteChangeSet','DeleteChangeSet') or
            ev.get('userIdentity',{}).get('arn')!=f'arn:aws:sts::{ACCOUNT}:assumed-role/{role}/matrixkeep-operator'
            or not ev.get('errorCode')): continue
        params=ev.get('requestParameters') or {}
        pair=(params.get('changeSetName'),params.get('stackName'))
        if pair[0] not in (NAME,EXPIRED,None):continue
        message=ev.get('errorMessage') or ''
        if pair[0] is None and not any(x in message for x in (STACK_ID,NAME,STACK)):continue
        found.append(dict(time=ev.get('eventTime'),action=ev['eventName'],
            request=next((k for k,v in FORMS.items() if pair==v),'unavailable'),
            category=classify(message)['category'],resource=resource(message),
            eventId=ev.get('eventID')))
    return dict(denied=found[:15],partial=bool(rows.get('NextToken')) or len(found)>15)

def audit_client(profile):
    require(re.fullmatch(r'[a-zA-Z0-9_-]+',profile),'Profile')
    cfg=configparser.RawConfigParser()
    cfg.read(HOME/'.aws/config')
    section=cfg['profile '+profile]
    require(section.get('sso_account_id')==ACCOUNT and
            (section.get('sso_session') or section.get('sso_start_url')) and
            not any(k in section for k in ('role_arn','credential_process','aws_access_key_id',
                                           'web_identity_token_file','source_profile','credential_source')),
            'Use an existing member SSO profile only')
    name=section['sso_role_name']
    require(re.fullmatch(r'[A-Za-z0-9_+=,.@-]+',name),'Permission set')
    read=client(profile,ENV)
    identify(read,'AWSReservedSSO_'+name+'_')
    return read

def main():
    os.umask(0o077)
    out=dict(account=ACCOUNT,region=REGION,observedUTC=utc(now()),writes=0,
             expectedPolicyExpiry=EXPIRY,expectedPolicyExpired=utc(now())>=EXPIRY)
    with tempfile.TemporaryDirectory(dir='/tmp') as d:
        path=Path(state_config(HOME,Path(d)))
        cfg=configparser.RawConfigParser()
        cfg.read(path)
        cfg['profile mk-state']['sso_role_name']='MatrixKeepRegistryWindow'
        with path.open('w') as f:cfg.write(f)
        read=client('mk-state',dict(ENV,AWS_CONFIG_FILE=str(path)))
        role=identify(read,WINDOW)
        out['windowRole']=role
        out['forms']=run_forms(read)
    out['matched']=[k for k,v in out['forms'].items() if v['status']=='MATCH']
    print('Verified matching reads:',out['matched'],flush=True)
    try:
        profile=input('Existing authorised staging audit SSO profile, or press Return for mk-preview (no new access): ').strip() or 'mk-preview'
    except EOFError:
        profile='mk-preview'
    try:
        read=audit_client(profile)
        for label,check in [('iam',policy_check),('cloudtrail',events)]:
            try:out[label]=check(read,role)
            except Denied as e:out[label]=e.safe
            except Exception as e:out[label]=type(e).__name__
    except Denied as e:out['audit']=e.safe
    except Exception as e:out['audit']=type(e).__name__
    path=Path(tempfile.mkdtemp(prefix='mk-window-read-',dir=HOME))/'window-read.json'
    path.write_text(json.dumps(out,indent=2))
    print(path.read_text())
    print('Read-only result:',path)
    print('No write authorised by this test. No changes submitted.')
    if sys.platform=='darwin':subprocess.run(['/usr/bin/open','-R',str(path)],check=False)
if __name__=='__main__':
    try:main()
    except Denied as e:sys.exit(json.dumps(e.safe))
    except Exception as e:sys.exit('Stopped safely: '+type(e).__name__)
