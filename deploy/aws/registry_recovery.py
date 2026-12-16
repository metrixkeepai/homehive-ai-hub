"""One-off guided recovery. Run beside (or import from) the pinned owner checkout."""
import configparser, contextlib, io, json, os, re, subprocess, sys, tempfile, time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from first_plan import BASE, STACK, Stop, command, operator, role, verify
from locked_registry import state_config
from registry_gate import check_state, require
from registry_window import (ACCOUNT, REGION, ROLE, DIGEST, NAMES, BUCKET, original,
                             private_plan, unique, utc, template)
from registry_changes import validate, preview, change_authority, change_scope, named_request
from registry_authorize import activate
from registry_receipt import main as receipt
from traceback import extract_tb

EXECUTOR = '90eff1ba82b0f09c6df6cb7025774f8f8cacf33e'
OLD = '2026-12-16T15:56:21Z'
CF = f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:'
STACK_ID = CF+'stack/'+STACK+'/fde48f10-f8f0-11f1-9832-0affcbc25cbf'
EXPIRED = CF+'changeSet/open-registry-74925dec2fdd-20261216155621/150cc553-ec23-4dd9-9f4e-848ff6301f9f'
IAM = f'arn:aws:iam::{ACCOUNT}:'
BOUNDARY = IAM+'policy/mk-aws-stg-plan-boundary'
HOME = Path.home()
ENV = dict(PATH=os.environ['PATH'], HOME=str(HOME), AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',
           AWS_EC2_METADATA_DISABLED='true', AWS_SHARED_CREDENTIALS_FILE=os.devnull)
def now():
    return datetime.now(timezone.utc)

def aws(*args, env=ENV, profile='mk-preview'):
    opts = ['--profile', profile] if profile else []
    return json.loads(command(['aws', *args, *opts, '--region', REGION, '--no-cli-pager',
                               '--output', 'json'], env, BASE) or '{}', object_pairs_hook=unique)

def cf(*args):
    return aws('cloudformation', *args, '--stack-name', STACK)

def body(*args):
    b = cf('get-template', '--template-stage', 'Original', *args)['TemplateBody']
    return json.loads(b, object_pairs_hook=unique) if isinstance(b, str) else b

def pending():
    out = cf('list-change-sets')
    require(not out.get('NextToken'), 'Partial change list')
    return [row['ChangeSetId'] for row in out['Summaries']
            if row['ExecutionStatus'] != 'EXECUTE_COMPLETE' and row['Status'] != 'DELETE_COMPLETE']

def stack(expected, status):
    require(role(aws('sts','get-caller-identity')) == operator, 'Operator')
    s, = cf('describe-stacks')['Stacks']
    require(s['StackId'] == STACK_ID and s['StackStatus'] == status and not s.get('RoleARN')
            and {p['ParameterKey']:p['ParameterValue'] for p in s['Parameters']} ==
            {'OperatorArn':operator,'AlertEmail':'aws-matrixkeep-staging@scalivora.com'}
            and body() == expected, 'Stack drift')

def stale():
    stack(original(), 'CREATE_COMPLETE')
    require(pending() == [EXPIRED], 'Unexpected pending change')
    args = ['--change-set-name', EXPIRED]
    require(validate(cf('describe-change-set', *args), body(*args), STACK_ID, OLD, False) == EXPIRED, 'Old preview mismatch')

def access(retire, until):
    # Preserve the historical policy for the 17:33 evidence comparison.
    # The combined read/write statement must never be installed again.
    def grant(actions, resource):
        return dict(Effect='Allow', Action=actions.split(), Resource=resource,
                    Condition={'DateLessThan':{'aws:CurrentTime':until}})
    rows = [grant('iam:GetRole iam:GetRolePolicy iam:ListRolePolicies iam:ListAttachedRolePolicies',
                  IAM+'role/'+ROLE), grant('iam:GetPolicy iam:GetPolicyVersion', BOUNDARY)]
    if retire:
        delete = grant('cloudformation:DescribeChangeSet cloudformation:DeleteChangeSet', STACK_ID)
        delete['Condition']['StringEquals'] = change_scope(EXPIRED)
        rows.append(delete)
    return dict(Version='2012-10-17', Statement=rows)

def recovery_policy(until, allow_retirement=False):
    doc = access(False,until)
    rows = doc['Statement']
    rows.append(dict(Effect='Allow', Action=['cloudformation:DescribeChangeSet'], Resource=STACK_ID,
        Condition={'DateLessThan':{'aws:CurrentTime':until},'StringEquals':{'aws:RequestedRegion':REGION}}))
    if allow_retirement:
        rows.append(dict(Effect='Allow',Action=['cloudformation:DeleteChangeSet'],Resource=STACK_ID,
            Condition={'DateLessThan':{'aws:CurrentTime':until},'StringEquals':change_scope(EXPIRED)}))
    return doc

@contextlib.contextmanager
def window():
    with tempfile.TemporaryDirectory(dir='/tmp') as d:
        path = Path(state_config(HOME, Path(d)))
        cfg = configparser.RawConfigParser()
        cfg.read(path)
        cfg['profile mk-state']['sso_role_name'] = 'MatrixKeepRegistryWindow'
        with path.open('w') as f:
            cfg.write(f)
        def call(*args):
            return aws(*args, profile='mk-state', env=dict(ENV, AWS_CONFIG_FILE=str(path), AWS_MAX_ATTEMPTS='1'))
        who = call('sts','get-caller-identity')
        require(who['Account'] == ACCOUNT and re.fullmatch(
            f'arn:aws:sts::{ACCOUNT}:assumed-role/AWSReservedSSO_MatrixKeepRegistryWindow_[0-9a-f]{{16}}/matrixkeep-operator',
            who['Arn']), 'Wrong window identity')
        yield call

def normal(v, key=''):
    if isinstance(v, dict):
        return {k:normal(x,k) for k,x in v.items()}
    if isinstance(v, list):
        return sorted([normal(x) for x in v], key=lambda x:json.dumps(x,sort_keys=True))
    return [v] if key in ('Action','Resource','AWS','s3:prefix') else v

def audit(call):
    def iam(action, *args):
        return call('iam', action, *args)
    r = ['--role-name',ROLE]
    b = ['--policy-arn',BOUNDARY]
    live = iam('get-role', *r)['Role']
    docs = original()['Resources']
    target = docs['DeployRole']['Properties']
    trust = target['AssumeRolePolicyDocument']
    trust['Statement'][0]['Principal']['AWS'] = operator
    require(live['Arn'] == IAM+'role/'+ROLE and live['PermissionsBoundary']['PermissionsBoundaryArn'] == BOUNDARY
            and normal(live['AssumeRolePolicyDocument']) == normal(trust)
            and iam('list-role-policies', *r)['PolicyNames'] == ['PlanOnly']
            and iam('list-attached-role-policies', *r)['AttachedPolicies'] == [], 'Deploy trust or binding drift')
    inline = iam('get-role-policy', *r, '--policy-name','PlanOnly')['PolicyDocument']
    version = iam('get-policy', *b)['Policy']['DefaultVersionId']
    doc = iam('get-policy-version', *b, '--version-id', version)['PolicyVersion']
    require(doc['IsDefaultVersion'] is True and normal(doc['Document']) ==
            normal(docs['PlanBoundary']['Properties']['PolicyDocument']) ==
            normal(inline) == normal(target['Policies'][0]['PolicyDocument']), 'IAM document drift')
    print('Verified original role trust, PlanOnly and PlanBoundary', version)

def empty():
    c = aws('sts','assume-role','--role-arn',IAM+'role/'+ROLE,'--role-session-name',
            'registry-recovery-read','--duration-seconds','900')['Credentials']
    env = dict(ENV, AWS_CONFIG_FILE=os.devnull,AWS_ACCESS_KEY_ID=c['AccessKeyId'],
               AWS_SECRET_ACCESS_KEY=c['SecretAccessKey'],AWS_SESSION_TOKEN=c['SessionToken'])
    def read(*args):
        return aws(*args, profile=None, env=env)
    verify(read('sts','get-caller-identity'),'deploy',REGION)
    check_state(lambda op,*a: read('s3api',op,'--bucket',BUCKET,'--expected-bucket-owner',ACCOUNT,*a))
    for name in NAMES:
        require(read('ecr','describe-repositories','--registry-id',ACCOUNT,'--repository-names',name)
                == {'verifiedAbsent':True}, 'ECR collision')
    print('State prefix empty, ten names absent')

def confirm(phrase):
    require(input('Type '+phrase+' to continue > ') == phrase, 'Cancelled')

def saved_matches(raw, policy):
    try:
        return json.loads(raw,object_pairs_hook=unique)==policy
    except (TypeError, ValueError):
        return False

def readback(policy):
    # Remove the generated copy so simply pressing Return cannot verify it.
    subprocess.run(['/usr/bin/pbcopy'],input=b'',check=True)
    until=min(row['Condition']['DateLessThan']['aws:CurrentTime'] for row in policy['Statement'])
    while utc(now())<until:
        print('Reload MatrixKeepRegistryWindow. Copy the complete SAVED inline JSON from AWS.')
        print('Use the editor only to select all and copy. Cancel without saving. Never paste JSON in Terminal.')
        confirm('COPIED')
        raw=subprocess.check_output(['/usr/bin/pbpaste'])
        if utc(now())>=until:break
        if saved_matches(raw,policy):
            print('Copied document matches. This does not prove effective permissions.')
            return
        print('Missing, malformed or different policy. No AWS request from this check.')
        print('Check the saved expiry and policy. Type RECOPY for another local comparison or stop.')
        confirm('RECOPY')
    raise ValueError('Saved policy expired')

def install(folder, label, policy):
    raw = json.dumps(policy, indent=2)
    path = folder/(label+'.json')
    with path.open('x') as f:
        f.write(raw)
    print(label, path, raw, sep='\n')
    subprocess.run(['/usr/bin/pbcopy'], input=raw.encode(), check=True)
    print('Review clipboard. Replace MatrixKeepRegistryWindow inline policy only. Wait for 093466102726 provisioning.')
    print('Check the saved end time',policy['Statement'][0]['Condition']['DateLessThan']['aws:CurrentTime'])
    print('Wait for Up to date on 093466102726. PROVISIONED clears your generated clipboard copy.')
    confirm('PROVISIONED')
    readback(policy)

def probe(call, arn):
    # Use the permission-set principal, not the operator used for ordinary inspection.
    cs = call('cloudformation','describe-change-set','--stack-name',STACK,'--change-set-name',arn)
    require(cs['ChangeSetId'] == arn and cs['StackId'] == STACK_ID and
            cs['ChangeSetName'] == change_scope(arn)['cloudformation:ChangeSetName'][0] and
            cs['Status'] == 'CREATE_COMPLETE' and cs['ExecutionStatus'] == 'AVAILABLE',
            'Window conditional read mismatch')
    print('LIVE READ PASSED', arn)

def retire(folder):
    stack(original(), 'CREATE_COMPLETE')
    stale()
    until = utc(now()+timedelta(hours=1))
    install(folder,'read-only',recovery_policy(until))
    with window() as call:
        probe(call,EXPIRED)
        audit(call)
    empty()
    proof = dict(account=ACCOUNT,region=REGION,stack=STACK_ID,change=EXPIRED,observed=utc(now()),
                 role='MatrixKeepRegistryWindow',available=True,planSHA256=DIGEST,writes=0)
    with (folder/'read-pass.json').open('x') as f:
        json.dump(proof,f,indent=2)
    print('Read evidence saved. No AWS writes by this script yet. The write condition remains unchanged.')
    confirm('PREPARE RETIREMENT')
    require(utc(now()) < until,'Read expired')
    stale()
    install(folder,'retire',recovery_policy(until,True))
    delete_once(until,folder)

def read_private(path):
    require(not path.is_symlink() and path.stat().st_uid==os.getuid() and
            not path.stat().st_mode & 0o077, 'Unsafe evidence file')
    return json.loads(path.read_text(),object_pairs_hook=unique)

def last_retirement(home):
    matches=[]
    for path in home.glob('mk-recovery-*/retire.json'):
        d=path.parent
        if d.is_symlink() or not (d/'read-pass.json').is_file():continue
        require(d.stat().st_uid==os.getuid() and not d.stat().st_mode & 0o077,'Evidence folder permissions')
        doc=read_private(path)
        expiry=doc['Statement'][0]['Condition']['DateLessThan']['aws:CurrentTime']
        cutoff=datetime.strptime(expiry,'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
        if cutoff<=now()+timedelta(minutes=2):continue
        proof=read_private(d/'read-pass.json')
        require(now()<cutoff<=now()+timedelta(hours=1) and doc==recovery_policy(expiry,True)
                and proof==dict(account=ACCOUNT,region=REGION,stack=STACK_ID,change=EXPIRED,
                    observed=proof['observed'],role='MatrixKeepRegistryWindow',available=True,
                    planSHA256=DIGEST,writes=0)
                and utc(cutoff-timedelta(hours=1))<=proof['observed']<=utc(now()),'Evidence mismatch')
        matches.append((expiry,d))
    require(len(matches)<=1,'Multiple active retirement artifacts')
    return matches[0] if matches else None

def resume(folder):
    require(not any(HOME.glob('mk-recovery-*/named-delete-attempt.json')), 'Named deletion already attempted')
    prior=last_retirement(HOME)
    if not prior:
        print('No matching unexpired local grant with two minutes remaining. No write attempted.')
        confirm('RENEW READ ONLY')
        return retire(folder)
    expiry,d=prior
    require(not (d/'named-delete-attempt.json').exists(),'Prior name write attempted')
    stale()
    print('Local retirement policy matches. Expected cutoff',expiry)
    readback(recovery_policy(expiry,True))
    with window() as call:
        probe(call,EXPIRED)
        audit(call)
    empty()
    delete_once(expiry,d)

def delete_once(until,folder):
    with window() as call:
        probe(call,EXPIRED)
        print('Delete stale preview only', EXPIRED)
        confirm('RETIRE OLD PREVIEW')
        stale()
        require(utc(now()) < until,'Retirement expired')
        args=named_request(call,EXPIRED,STACK_ID)
        require(utc(now())<until,'Retirement expired')
        with (folder/'named-delete-attempt.json').open('x') as f:
            json.dump(dict(utc=utc(now()),stack=STACK_ID,change=EXPIRED,args=args),f)
        try:
            call('cloudformation','delete-change-set',*args)
        except Stop:
            print('No retry. Checking stack and pending change after the failed request.')
            try:
                stale()
                print('Original stack and exact old preview still present and available.')
            except Exception:
                print('Outcome uncertain. Stop for reconciliation.')
            raise
        for _ in range(12):
            if pending() == []:
                break
            time.sleep(3)
    require(pending() == [], 'Deletion not confirmed')
    stack(original(),'CREATE_COMPLETE')
    print('Deletion verified. No pending changes. Keep IAM editor ready. No other deploys.')
    confirm('READY FOR PREVIEW')
    stack(original(), 'CREATE_COMPLETE')
    with window() as call:
        audit(call)
    empty()

def change(folder, restore, resume_close=False):
    active = pending()
    require(not active or (resume_close and restore and len(active)==1),'Other changes pending')
    if restore:
        info, = cf('describe-stacks')['Stacks']
        require(info['StackId'] == STACK_ID and info['StackStatus'] == 'UPDATE_COMPLETE', 'Restore target')
    if active:
        arn, = active
        change_scope(arn)
        require('/close-registry-' in arn,'Not a restoration preview')
        start=utc(datetime.strptime(arn.split('/')[-2][-14:],'%Y%m%d%H%M%S').replace(tzinfo=timezone.utc))
        args=['--change-set-name',arn]
        require(body()==template(start) and validate(cf('describe-change-set',*args),body(*args),
                STACK_ID,start,True)==arn, 'Unexpected restoration preview')
        print('Already pending restoration',arn)
        confirm('REVIEWED EXISTING RESTORE')
        data=dict(expires=utc(now()+timedelta(hours=1)))
        policy=change_authority(STACK_ID,arn,data['expires'])
    else:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            preview(restore)
        print(buf.getvalue())
        path = Path(buf.getvalue().splitlines()[0])
        data = json.loads((path/'change.json').read_text(),object_pairs_hook=unique)
        arn = data['change']
        policy = change_authority(STACK_ID,arn,data['expires'])
        require(data['restore'] is restore and data['planSHA256'] == DIGEST and
                policy == json.loads((path/'authority.json').read_text(),object_pairs_hook=unique), 'Authority mismatch')
    if not restore:
        start = datetime.strptime(arn.split('/')[-2][-14:],'%Y%m%d%H%M%S').replace(tzinfo=timezone.utc)
        print('Activate before',utc(start+timedelta(minutes=30)),'apply before',utc(start+timedelta(minutes=40)))
    install(folder,'close' if restore else 'open',policy)
    require(pending() == [arn] and utc(now()) < data['expires'], 'Unexpected change or deadline')
    if not restore:
        require(start <= now() < start+timedelta(minutes=30), 'Window expired')
    with window() as call:
        probe(call, arn)
    def before_write():
        require(utc(now())<data['expires'] and pending()==[arn], 'Unexpected changes or expired grant')
        live,=cf('describe-stacks')['Stacks']
        require(live['StackId']==STACK_ID and not live.get('RoleARN') and
                live['StackStatus']==('UPDATE_COMPLETE' if restore else 'CREATE_COMPLETE'), 'Stack changed')
    try:
        activate(arn,before_write)
    except Stop:
        print('No automatic retry. Read-only status after failed operation:')
        try:
            live,=cf('describe-stacks')['Stacks']
            require(live['StackId']==STACK_ID,'Stack mismatch')
            change_status=cf('describe-change-set','--change-set-name',arn)
            print(json.dumps(dict(stack=live['StackStatus'],change=change_status['Status'],
                execution=change_status['ExecutionStatus'],originalTemplate=body()==original())))
        except Exception:
            print('Outcome uncertain. Reconcile before taking any further action.')
        raise

def finish(folder):
    stack(original(),'UPDATE_COMPLETE')
    install(folder,'audit',access(False,utc(now()+timedelta(hours=1))))
    with window() as call:
        audit(call)
    print('Remove MatrixKeepRegistryWindow assignment now and clear its inline policy. Keep operator access.')
    confirm('REMOVED')
    result = receipt()
    (folder/'independent.json').write_text(json.dumps(result,indent=2))
    print(json.dumps(result,indent=2))
    print('Compare with the executor receipt.json. Both receipts required before publishing.')

def main(mode):
    os.umask(0o077)
    if mode == '--offline':
        import registry_authorize, registry_changes, safe_diagnostics
        root = Path(__file__).resolve().parent
        require(all(Path(m.__file__).resolve().parent == root for m in (registry_changes,registry_authorize,safe_diagnostics))
                and registry_authorize.validate is validate, 'Wrong policy modules')
        for a in (EXPIRED, EXPIRED.replace('/open-', '/close-')):
            cond = change_authority(STACK_ID, a, OLD)['Statement'][1]['Condition']['StringEquals']
            require(cond == {'aws:RequestedRegion': REGION, 'cloudformation:ChangeSetName':[a.split('/')[-2],a]},
                    'Invalid change condition')
        require(recovery_policy(OLD,True)['Statement'][-1]['Condition']['StringEquals'] == change_scope(EXPIRED),
                'Invalid retirement condition')
        print('Offline recovery policy checks passed. No window started.')
        return
    require(mode in ('--recover','--resume','--restore-only','--audit-restored'), 'Mode')
    require(command(['git','rev-parse','HEAD'],ENV,BASE).decode().strip() == EXECUTOR
            and not command(['git','status','--porcelain','--','.'],ENV,BASE).strip(), 'Checkout')
    folder = Path(tempfile.mkdtemp(prefix='mk-recovery-',dir=HOME))
    print('Recovery directory',folder)
    if mode in ('--recover','--resume'):
        confirm('SINGLE WRITER')
        require(not any(HOME.glob('.mk-ecr-*/attempt.json')), 'Unresolved apply attempt')
        private_plan(HOME)
        (resume if mode=='--resume' else retire)(folder)
        change(folder,False)
        print('Opening verified. Restore even if apply fails. Never retry a partial apply.')
        try:
            rc = subprocess.run(['bash','owner-registry.sh',EXECUTOR,'--apply-reviewed'],cwd=BASE,env=ENV).returncode
        except OSError:
            rc = 126
        print('Executor exit',rc)
        if rc:
            print('Keep private recovery files. No retry. Confirm Terraform is stopped before restoration.')
            confirm('TERRAFORM STOPPED')
    if mode != '--audit-restored':
        require(role(aws('sts','get-caller-identity')) == operator, 'Operator')
        if mode == '--restore-only':
            confirm('TERRAFORM STOPPED')
        change(folder,True,resume_close=(mode=='--restore-only'))
    finish(folder)

if __name__ == '__main__':
    try:
        main(sys.argv[1] if len(sys.argv)==2 else '')
    except Stop as e:
        e.payload.pop('applied',None)
        print(json.dumps(e.payload))
        sys.exit('Inspect stack and change status. Never retry an uncertain operation.')
    except (Exception,KeyboardInterrupt) as e:
        reason = str(e) if isinstance(e,ValueError) and re.fullmatch('[A-Za-z ]{1,70}',str(e)) else type(e).__name__
        sys.exit('Stopped at line '+str([(f.name,f.lineno) for f in extract_tb(e.__traceback__)[-4:]])+' / '+reason+'. Check stack and changes. No automatic retries.')
