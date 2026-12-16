"""Read-only incident capture for the 21:43 UTC renewal. Never authorises a write."""
import configparser, json, os, re, subprocess, tempfile
from pathlib import Path
from urllib.parse import unquote
import registry_recovery as r
from registry_probe import client, identify, Denied, resource

END = '2026-12-16T22:43:44Z'
START = '2026-12-16T21:43:44Z'
AUDIT = 'MatrixKeepWindowAudit'

def compare(doc):
    if isinstance(doc,str):
        doc=json.loads(unquote(doc) if doc.startswith('%') else doc,object_pairs_hook=r.unique)
    rows=doc['Statement']
    if isinstance(rows,dict): rows=[rows]
    dates=[s.get('Condition',{}).get('DateLessThan',{}).get('aws:CurrentTime') for s in rows]
    return dict(matchesRenewal=r.normal(doc)==r.normal(r.recovery_policy(END)),
                deadlines=[x if isinstance(x,str) and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ',x)
                           else 'unknown' for x in dates])

def event(ev,role):
    if ev.get('recipientAccountId')!=r.ACCOUNT or ev.get('awsRegion')!=r.REGION or ev.get('eventSource')!='cloudformation.amazonaws.com':
        return
    when=ev['eventTime']
    if ev['eventName'] not in ('DescribeChangeSet','DeleteChangeSet','ExecuteChangeSet'):return
    who=ev['userIdentity'].get('arn','')
    expected=f'arn:aws:sts::{r.ACCOUNT}:assumed-role/{role}/matrixkeep-operator'
    if who!=expected:return
    p=ev.get('requestParameters') or {}
    def form(x,arn,name):
        return 'omitted/unknown' if not x else 'full' if x==arn else 'short' if x==name else 'other'
    return dict(time=when,insideGeneratedInterval=START<=when<END,action=ev['eventName'],
                stack=form(p.get('stackName'),r.STACK_ID,r.STACK),
                change=form(p.get('changeSetName'),r.EXPIRED,r.EXPIRED.split('/')[-2]),
                resource=resource(ev.get('errorMessage') or ''),error=ev.get('errorCode'))

def audit_role(read,role):
    def iam(op,*args):
        return read('iam',op,'--role-name',role,*args)
    obj=iam('get-role')['Role']
    r.require(obj['Arn']==f'{r.IAM}role/aws-reserved/sso.amazonaws.com/{r.REGION}/{role}','Unexpected role')
    names=iam('list-role-policies')['PolicyNames']
    return dict(boundary=bool(obj.get('PermissionsBoundary')),
        attached=len(iam('list-attached-role-policies')['AttachedPolicies']),
        inline=[compare(iam('get-role-policy','--policy-name',n)['PolicyDocument']) for n in names])

def trail(read,role):
    page=read('cloudtrail','lookup-events','--lookup-attributes','AttributeKey=Username,AttributeValue=matrixkeep-operator',
        '--start-time','2026-12-16T18:20:00Z','--end-time','2026-12-16T22:50:00Z','--max-items','300')
    rows=[event(json.loads(x['CloudTrailEvent']),role) for x in page['Events']]
    return dict(truncated=bool(page.get('NextToken')),events=[x for x in rows if x])

def session(d,name):
    path=Path(r.state_config(r.HOME,Path(d)))
    cfg=configparser.RawConfigParser()
    cfg.read(path)
    cfg['profile mk-state']['sso_role_name']=name
    with path.open('w') as f: cfg.write(f)
    read=client('mk-state',dict(r.ENV,AWS_CONFIG_FILE=str(path)))
    return read,identify(read,'AWSReservedSSO_'+name+'_')

def attempt(fn):
    try:return fn()
    except Denied as ex:return ex.safe
    except Exception as ex:return {'unverified':type(ex).__name__}

def main():
    os.umask(0o077)
    out=dict(checked=r.utc(r.now()),expiry=END,expired=r.utc(r.now())>=END,writes=0)
    out['namedAttemptRecorded']=any(r.HOME.glob('mk-recovery-*/named-delete-attempt.json'))
    out['applyAttemptRecorded']=any(r.HOME.glob('.mk-ecr-*/attempt.json'))
    out['localRenewalMatches']=attempt(lambda:sum(compare(r.read_private(p))['matchesRenewal']
        for p in r.HOME.glob('mk-recovery-*/read-only.json') if not p.parent.is_symlink()))
    out['originalStackAndOnlyOldPreview']=attempt(lambda:r.stale() is None)
    with tempfile.TemporaryDirectory() as d:
        def current():
            read,role=session(d,'MatrixKeepRegistryWindow')
            out['role']=role
            if r.utc(r.now())<END:
                out['siblingRead']=attempt(lambda:read('iam','get-role','--role-name',r.ROLE)['Role']['Arn']==r.IAM+'role/'+r.ROLE)
            return True
        out['windowIdentity']=attempt(current)
    if out.get('role') and input('Already authorised MatrixKeepWindowAudit available? Type YES or press Return to skip > ')=='YES':
        with tempfile.TemporaryDirectory() as d:
            def evidence():
                read,_=session(d,AUDIT)
                out['member']=attempt(lambda:audit_role(read,out['role']))
                out['trail']=attempt(lambda:trail(read,out['role']))
                return True
            out['auditIdentity']=attempt(evidence)
    if input('Copy the current Identity Center inline policy JSON only, then type COPY or Return to skip > ')=='COPY':
        out['console']=attempt(lambda:compare(subprocess.check_output(['/usr/bin/pbpaste'],text=True)))
    if out.get('role') and input('Optional member CloudTrail event JSON on clipboard? Type EVENT or Return to skip > ')=='EVENT':
        out['consoleEvent']=attempt(lambda:event(json.loads(subprocess.check_output(
            ['/usr/bin/pbpaste'],text=True),object_pairs_hook=r.unique),out['role']))
    path=Path(tempfile.mkdtemp(prefix='mk-evidence-',dir=r.HOME))/'incident.json'
    with path.open('x') as f:json.dump(out,f,indent=2)
    print(json.dumps(out,indent=2))
    print('Read-only evidence only. No deployment clearance.',path)

if __name__=='__main__':main()
