"""Local federated IAM Identity Center administrator only. No staging credentials."""
import sys,subprocess,json,os,re,time,hashlib
from pathlib import Path
D=Path.home()/'mk-publication-50489148315-20261219132200'
INST='arn:aws:sso:::instance/ssoins-75355be13f9ec578'
PS='arn:aws:sso:::permissionSet/ssoins-75355be13f9ec578/ps-7535e0d2c6efb18e'
OP=PS.rsplit('/',1)[0]+'/ps-7535d0ee98553ddf'
ACCOUNT='093466102726'
OPEN='7fba82759dcf67157327c22d7425e35edda339fe37ef4c6e62cf07bc7fee690c'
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
def main(mode):
    from datetime import datetime,timezone
    now=lambda:datetime.now(timezone.utc)
    start=datetime(2026,12,19,13,22,tzinfo=timezone.utc)
    who=api('sts','get-caller-identity')
    require(who['Account']=='070786844541' and re.fullmatch('arn:aws:sts::070786844541:assumed-role/AWSReservedSSO_[A-Za-z0-9_+=,.@-]+_[a-f0-9]{16}/[^/]+',who['Arn']),'Federated management SSO administrator required. No root, IAM users or staging profiles.')
    print('Federated management SSO confirmed')
    instance,=[x for x in api('sso-admin','list-instances')['Instances'] if x['InstanceArn']==INST]
    operator,=assigned(OP)
    uid=operator['PrincipalId']
    require(operator['PrincipalType']=='USER' and api('identitystore','describe-user','--identity-store-id',instance['IdentityStoreId'],'--user-id',uid)['UserName']=='matrixkeep-operator','Wrong principal')
    require(ps('describe-permission-set')['PermissionSet']['Name']=='MatrixKeepBootstrapExecutor','Wrong role')
    require(not ps('list-managed-policies-in-permission-set')['AttachedManagedPolicies'] and not ps('list-customer-managed-policy-references-in-permission-set')['CustomerManagedPolicyReferences'],'Additional policies')
    accounts=ps('list-accounts-for-provisioned-permission-set')['AccountIds']
    active=assigned(PS)
    target=['--target-type','AWS_ACCOUNT','--target-id',ACCOUNT]
    assignment=target+['--principal-type','USER','--principal-id',uid]
    before=current()
    if mode in ['check','open']:
        require(not accounts and not active and before==CLOSED,'Expected unassigned deny-all baseline')
        expected=OPEN
        policy=json.loads((D/'opening-executor.json').read_bytes())
        require(-3600<(now()-start).total_seconds()<0,'Outside opening preparation')
    else:
        require(accounts==[ACCOUNT] and active==[dict(operator,PermissionSetArn=PS)],'Unexpected account or assignment')
        if mode=='restore':
            require(digest(before)==OPEN and 0<=(now()-start).total_seconds()<3600,'Wrong opening policy or restore time')
            expected=input('Independently verified restoration SHA256: ').strip()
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
    require(current()==policy and assigned(PS)==[dict(operator,PermissionSetArn=PS)],'Assignment readback')
    require(ps('list-accounts-for-provisioned-permission-set','--provisioning-status','LATEST_PERMISSION_SET_PROVISIONED')['AccountIds']==[ACCOUNT],'Provisioning not current')
    if mode=='close':
        wait('account-assignment-deletion',ps('delete-account-assignment',*assignment)['AccountAssignmentDeletionStatus'])
        require(not assigned(PS) and current()==CLOSED,'Cleanup not confirmed')
        print('PASS executor deny-all restored and assignment absent')
    print('PASS administrator',mode,expected)
if __name__=='__main__':
    for k in list(os.environ):
        if k.startswith('AWS_'):del os.environ[k]
    os.environ.update(AWS_MAX_ATTEMPTS='1',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true')
    profile,mode=sys.argv[1:]
    require(re.fullmatch('[A-Za-z0-9._-]+',profile) and profile not in ('mk-preview','mk-bootstrap'),'Use federated administrator profile')
    main(mode)
