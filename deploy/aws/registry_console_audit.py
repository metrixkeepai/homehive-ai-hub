"""Offline comparison of console evidence against the 17:33 UTC window. No AWS calls."""
import json, os, subprocess, tempfile, sys
from pathlib import Path
from datetime import datetime, timezone
from registry_recovery import access, normal, unique, ACCOUNT, REGION, STACK, STACK_ID, EXPIRED
from registry_probe import EXPIRY, FORMS, resource
from safe_diagnostics import classify

ROLE = 'AWSReservedSSO_MatrixKeepRegistryWindow_f7a4222ff6926047'
OBSERVED = '2026-12-16T17:33:13Z'
def normalize(doc):
    out = normal(doc)
    if isinstance(out.get('Statement'),dict):
        out['Statement']=[out['Statement']]
    return out

def compare(doc):
    expected=normalize(access(True,EXPIRY))
    target=normalize(doc)
    rows=target['Statement']
    wanted=next(s for s in expected['Statement'] if 'cloudformation:DescribeChangeSet' in s['Action'])
    def check(action):
        candidates=[s for s in rows if action in s.get('Action',[])]
        if len(candidates)!=1:
            return {'literalActionCount':len(candidates)}
        s=candidates[0]
        cond=s.get('Condition',{})
        equals=cond.get('StringEquals',{})
        expiry=cond.get('DateLessThan',{}).get('aws:CurrentTime')
        alive=None
        if isinstance(expiry,str):
            try:
                alive=datetime.fromisoformat(OBSERVED.replace('Z','+00:00')) < datetime.fromisoformat(expiry.replace('Z','+00:00'))
            except (TypeError,ValueError):pass
        return dict(allow=s.get('Effect')=='Allow',exactStack=s.get('Resource')==wanted['Resource'],
            regionMatches=equals.get('aws:RequestedRegion')==REGION,
            nameAndArnMatch=equals.get('cloudformation:ChangeSetName')==wanted['Condition']['StringEquals']['cloudformation:ChangeSetName'],
            cutoffMatches=expiry==EXPIRY,unexpiredAtProbe=alive,exactConditions=cond==wanted['Condition'])
    return dict(matchesReviewedDocument=expected==target,containsDeny=any(s.get('Effect')=='Deny' for s in rows),
                describe=check('cloudformation:DescribeChangeSet'),delete=check('cloudformation:DeleteChangeSet'))

def event(row):
    if (row.get('recipientAccountId')!=ACCOUNT or row.get('awsRegion')!=REGION or
        row.get('eventSource')!='cloudformation.amazonaws.com' or row.get('eventName')!='DescribeChangeSet'
        or row.get('userIdentity',{}).get('arn')!=f'arn:aws:sts::{ACCOUNT}:assumed-role/{ROLE}/matrixkeep-operator'
        or row.get('errorCode') not in ('AccessDenied','AccessDeniedException')):
        raise ValueError()
    dt=datetime.strptime(row['eventTime'],'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    if not '2026-12-16T17:32:00Z' <= row['eventTime'] <= '2026-12-16T17:36:00Z':
        raise ValueError()
    p=row.get('requestParameters') or {}
    pair=(p.get('changeSetName'),p.get('stackName'))
    if pair[0] not in (None,EXPIRED,EXPIRED.split('/')[-2]) or pair[1] not in (None,STACK,STACK_ID):
        raise ValueError()
    msg=row.get('errorMessage') or ''
    return dict(utc=dt.isoformat(),request=next((k for k,v in FORMS.items() if pair==v),'not recorded'),
                category=classify(msg)['category'],deniedResource=resource(msg),callerMatches=True)

def clipboard(label,fn):
    while True:
        choice=input('Copy '+label+' JSON now. Return to read it, or type SKIP if unavailable > ')
        if choice.strip().upper()=='SKIP':return None
        try:
            raw=subprocess.check_output(['/usr/bin/pbpaste'],timeout=5)
            doc=json.loads(raw,object_pairs_hook=unique)
            if not isinstance(doc,dict):raise ValueError()
            result=fn(doc)
            print('Captured summary only.')
            return result
        except Exception:
            print('Could not validate this JSON. Check the selected document or type SKIP.')

def choice(prompt,allowed):
    while True:
        answer=input(prompt+' ['+'/'.join(allowed)+'] > ').strip().lower()
        if answer in allowed:return answer

def main():
    os.umask(0o077)
    out=dict(account=ACCOUNT,role=ROLE,observed=OBSERVED,source='owner console copies and owner observations')
    docs={}
    for name,label in [('permissionSet','MatrixKeepRegistryWindow inline policy'),('memberRole',ROLE+' inline policy')]:
        def capture(doc):
            result=compare(doc)
            docs[name]=normalize(doc)
            return result
        out[name]=clipboard(label,capture)
        if name=='permissionSet':
            out['provisioning']=choice('Member account status',['current','outdated','failed','unknown'])
    out['documentsEqual']=docs['permissionSet']==docs['memberRole'] if len(docs)==2 else None
    out['roleBoundary']=choice('Window role permissions boundary',['present','absent','unknown'])
    out['otherPolicies']=choice('Other policies on window role',['present','absent','unknown'])
    out['denial']=clipboard('one matching CloudTrail Event record',event)
    out['orgReview']=choice('SCP review by authorised auditor',['blocked','no-block-found','unknown'])
    path=Path(tempfile.mkdtemp(prefix='mk-iam-evidence-',dir=Path.home()))/'window-comparison.json'
    path.write_text(json.dumps(out,indent=2))
    print(path.read_text())
    print(path)
    if sys.platform=='darwin':subprocess.run(['/usr/bin/open','-R',str(path)],check=False)
if __name__=='__main__':main()
