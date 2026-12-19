"""Local federated IAM Identity Center administrator only. No staging credentials."""
import sys,subprocess,json,os,re,time,hashlib
from pathlib import Path
D=Path.home()/'mk-publication-50489148315-20261219141200'
INST='arn:aws:sso:::instance/ssoins-75355be13f9ec578'
PS='arn:aws:sso:::permissionSet/ssoins-75355be13f9ec578/ps-7535e0d2c6efb18e'
OP=PS.rsplit('/',1)[0]+'/ps-7535d0ee98553ddf'
ACCOUNT='093466102726'
OPEN='8d7d86816664d28bb447f01b4c1ab0fbb4788530c1cddaece2967841f2ab026f'
CLOSED={'Statement':[{'Action':'*','Effect':'Deny','Resource':'*','Sid':'Closed50389845395'}],'Version':'2012-10-17'}
def require(ok,msg):
    if not ok:raise ValueError(msg)
def raw(x):return json.dumps(x,sort_keys=True,separators=(',',':'))
def digest(x):return hashlib.sha256(raw(x).encode()).hexdigest()
def api(service,method,*args):
    data=subprocess.check_output(['aws','--profile',profile,'--region','eu-west-2','--output','json','--no-cli-pager',service,method,*args],timeout=75)
    return json.loads(data) if data.strip() else {}
def sso(method,*args):
    return api('sso-admin',method,'--instance-arn',INST,*args)
def ps(method,*args):
    return sso(method,'--permission-set-arn',PS,*args)
def assigned(arn):
    return sso('list-account-assignments','--permission-set-arn',arn,'--account-id',ACCOUNT)['AccountAssignments']
def current():return json.loads(ps('get-inline-policy-for-permission-set')['InlinePolicy'])
def wait(label,status):
    for _ in range(60):
        if status['Status']=='SUCCEEDED':return
        require(status['Status']=='IN_PROGRESS','Administrator operation failed. Reconcile before retrying.')
        time.sleep(4)
        key={'account-assignment-creation':'AccountAssignmentCreationStatus','account-assignment-deletion':'AccountAssignmentDeletionStatus','permission-set-provisioning':'PermissionSetProvisioningStatus'}[label]
        status=sso('describe-'+label+'-status',('--provision-permission-set-request-id' if label=='permission-set-provisioning' else '--'+label+'-request-id'),status['RequestId'])[key]
    raise ValueError('Provisioning uncertain. Check Identity Center.')
def main(mode,confirmed=None):
    from datetime import datetime,timezone
    now=lambda:datetime.now(timezone.utc)
    start=datetime(2026,12,19,14,12,tzinfo=timezone.utc)
    who=api('sts','get-caller-identity')
    require(who['Account']=='070786844541' and who['Arn']=='arn:aws:sts::070786844541:assumed-role/AWSReservedSSO_MatrixKeepStagingAccessAdmin_5e9c8c365b16c4b4/matrixkeep-access-admin','Federated management SSO administrator required. No root, IAM users or staging profiles.')
    print('Federated management SSO confirmed')
    operator,=assigned(OP)
    uid=operator['PrincipalId']
    require(operator['PrincipalType']=='USER' and hashlib.sha256(uid.encode()).hexdigest()=='300877ed860d6519d5e0ba0f0cf40aecbf8c7b050e777e21945c88d61a6f461b','Wrong principal')
    require(ps('describe-permission-set')['PermissionSet']['Name']=='MatrixKeepBootstrapExecutor','Wrong role')
    require(not ps('list-managed-policies-in-permission-set')['AttachedManagedPolicies'] and not ps('list-customer-managed-policy-references-in-permission-set')['CustomerManagedPolicyReferences'],'Additional policies')
    accounts=ps('list-accounts-for-provisioned-permission-set')['AccountIds']
    active=assigned(PS)
    target=['--target-type','AWS_ACCOUNT','--target-id',ACCOUNT]
    assignment=target+['--principal-type','USER','--principal-id',uid]
    before=current()
    if mode=='cancel':
        if active:
            require(accounts==[ACCOUNT] and active==[dict(operator,PermissionSetArn=PS)],'Check current assignment')
            return main('close')
        require(not accounts and (before==CLOSED or digest(before)==OPEN),'Uncertain provisioning')
        if before!=CLOSED:
            require(not assigned(PS) and current()==before,'Concurrent assignment')
            ps('put-inline-policy-to-permission-set','--inline-policy',raw(CLOSED))
        require(current()==CLOSED and not assigned(PS),'Cleanup not confirmed')
        print('Executor denied and unassigned.')
        return
    if mode in ['check','open']:
        require(not accounts and not active and before==CLOSED,'Expected unassigned deny-all baseline')
        expected=OPEN
        policy=json.loads((D/'opening-executor.json').read_bytes())
        require(mode=='check' or -3600<(now()-start).total_seconds()<0,'Outside opening preparation')
    else:
        require(accounts==[ACCOUNT] and active==[dict(operator,PermissionSetArn=PS)],'Unexpected account or assignment')
        if mode=='restore':
            require(digest(before)==OPEN and 0<=(now()-start).total_seconds()<3600,'Wrong opening policy or restore time')
            expected=confirmed or input('Independently verified restoration SHA256: ').strip()
            policy=json.loads((D/'restore-executor.json').read_bytes())
            require(expected==json.loads((D/'restore-review.json').read_bytes())['executorSHA256'],'Restore review mismatch')
        else:
            require(mode=='close','Unknown mode')
            require(digest(before)==OPEN or before==CLOSED or digest(before)==json.loads((D/'restore-review.json').read_bytes())['executorSHA256'],'Unknown current policy')
            policy=CLOSED
            expected=digest(policy)
    require(digest(policy)==expected,'Policy mismatch')
    if mode=='check':
        print('PASS baseline denied and unassigned, operator verified. No writes.')
        return
    require(current()==before and assigned(PS)==active,'Concurrent modification')
    ps('put-inline-policy-to-permission-set','--inline-policy',raw(policy))
    require(current()==policy,'Readback mismatch')
    if mode=='open':
        wait('account-assignment-creation',ps('create-account-assignment',*assignment)['AccountAssignmentCreationStatus'])
    else:
        wait('permission-set-provisioning',ps('provision-permission-set',*target)['PermissionSetProvisioningStatus'])
    for _ in range(12):
        if current()==policy and assigned(PS)==[dict(operator,PermissionSetArn=PS)] and ps('list-accounts-for-provisioned-permission-set','--provisioning-status','LATEST_PERMISSION_SET_PROVISIONED')['AccountIds']==[ACCOUNT]:break
        time.sleep(3)
    else:raise ValueError('Provisioning readback failed')
    if mode=='close':
        wait('account-assignment-deletion',ps('delete-account-assignment',*assignment)['AccountAssignmentDeletionStatus'])
        require(not assigned(PS) and current()==CLOSED,'Cleanup not confirmed')
        print('PASS executor deny-all restored and assignment absent')
    print('PASS administrator',mode,expected)
def cancel_before_execution():
    main('cancel')
if __name__=='__main__':
    for k in list(os.environ):
        if k.startswith('AWS_'):del os.environ[k]
    os.environ.update(AWS_MAX_ATTEMPTS='1',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true')
    profile,mode=sys.argv[1:]
    require(re.fullmatch('[A-Za-z0-9._-]+',profile) and profile not in ('mk-preview','mk-bootstrap'),'Use federated administrator profile')
    main(mode)
