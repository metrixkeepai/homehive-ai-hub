"""Staging metadata only. Never requests credentials, changes access, or touches a publisher."""
import sys, configparser, concurrent.futures, fnmatch, hashlib, json, os, re, subprocess, tempfile
from pathlib import Path
from datetime import datetime,timezone
HERE=Path(__file__).resolve().parent
ACCOUNT='093466102726'
REGION='eu-west-2'
ADMIN='arn:aws:sts::070786844541:assumed-role/AWSReservedSSO_MatrixKeepStagingAccessAdmin_5e9c8c365b16c4b4/matrixkeep-access-admin'
OP='arn:aws:sts::093466102726:assumed-role/AWSReservedSSO_MatrixKeepStagingOperator_bf76fb0451b66513/matrixkeep-operator'
INSTANCE='arn:aws:sso:::instance/ssoins-75355be13f9ec578'
OPSET=INSTANCE.replace(':instance/',':permissionSet/')+'/ps-7535d0ee98553ddf'
UID='300877ed860d6519d5e0ba0f0cf40aecbf8c7b050e777e21945c88d61a6f461b'
PIN='a601deb4f77c84bd7e88925f2504664d0f37b4685b05ff5f647b42d86a89c8ed'
ACTIONS=['DescribeImages','DescribeImageScanFindings','BatchGetImage','BatchCheckLayerAvailability','DescribeRepositories']
READER='MatrixKeepECRRead50335977929'
ALLOWED={'sts':{'get-caller-identity'},'sso-admin':{'list-permission-sets-provisioned-to-account','describe-permission-set','get-inline-policy-for-permission-set','list-account-assignments','list-managed-policies-in-permission-set','list-customer-managed-policy-references-in-permission-set'},
         'ecr':{'describe-images','describe-image-scan-findings','batch-get-image','batch-check-layer-availability','describe-repositories'}}
def sha(b):return hashlib.sha256(b).hexdigest()
def require(ok,msg):
    if not ok:raise ValueError(msg)
def error(raw):
    s=raw.decode(errors='ignore').lower()
    for label in ('identity-based policy','permissions boundary','service control policy','resource-based policy','session policy','vpc endpoint policy','resource control policy'):
        if label in s:
            if 'explicit deny' in s:return 'explicit-deny/'+label
            if 'because no ' in s:return 'missing-allow/'+label
    if 'expired' in s or 'sso session' in s or 'error loading sso token' in s or 'sso token has' in s:return 'session-unavailable'
    code=re.search(rb'\(([a-zA-Z]+(?:Exception|Denied|Error))\)',raw)
    return code[1].decode() if code else 'CLI-error'
def aws(profile,service,action,*args,config=None):
    require(action in ALLOWED.get(service,set()),'operation')
    require((profile=='mk-admin' and service in ('sts','sso-admin')) or
            (profile in ('mk-preview','mk-audit-read') and service in ('sts','ecr')),'profile')
    env={k:v for k,v in os.environ.items() if k in ('HOME','PATH','LANG','TMPDIR')}
    env.update(AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true',AWS_MAX_ATTEMPTS='2',AWS_SHARED_CREDENTIALS_FILE=os.devnull)
    if config:env['AWS_CONFIG_FILE']=str(config)
    try:
        p=subprocess.run(['aws','--no-cli-pager','--region',REGION,'--profile',profile,'--output','json',service,action,*args],env=env,capture_output=True,timeout=65)
    except subprocess.TimeoutExpired:raise ValueError('timeout') from None
    if p.returncode:raise ValueError(error(p.stderr))
    return json.loads(p.stdout)
def seq(x):return x if isinstance(x,list) else [x]
def summarize(policy):
    keys={'Allow':set(),'Deny':set()}
    for s in seq(policy.get('Statement',[])):
        for action in ACTIONS:
            if any(fnmatch.fnmatchcase('ecr:'+action.lower(),v.lower()) for v in seq(s.get('Action',[]))):
                keys[s['Effect']].add(action)
    return {k:sorted(v) for k,v in keys.items()}
def discover(out):
    require(aws('mk-admin','sts','get-caller-identity')['Arn']==ADMIN,'administrator identity mismatch')
    def api(action,*args):
        return aws('mk-admin','sso-admin',action,'--instance-arn',INSTANCE,*args)
    try:sets=api('list-permission-sets-provisioned-to-account','--account-id',ACCOUNT)['PermissionSets']
    except ValueError as e:
        out['listing']=str(e)
        sets=[OPSET]
    for arn in sets:
        def ps(action,*args):return api(action,'--permission-set-arn',arn,*args)
        try:
            name='MatrixKeepStagingOperator' if arn==OPSET else ps('describe-permission-set')['PermissionSet']['Name']
            if not re.fullmatch(r'MatrixKeep(?:StagingOperator|StagingDiscovery|RegistryState|WindowAudit|RegistryWindow|[A-Za-z0-9]*(?:ECR|Registry|Audit|Discovery|ReadOnly)[a-zA-Z0-9]*)',name):continue
            row=out[name]={}
            users=ps('list-account-assignments','--account-id',ACCOUNT)['AccountAssignments']
            row['operator']=any(x['PrincipalType']=='USER' and sha(x['PrincipalId'].encode())==UID for x in users)
            policy=json.loads(ps('get-inline-policy-for-permission-set').get('InlinePolicy') or '{}')
            row['inlineActionHintsOnly']=summarize(policy)
            row['awsManaged']=[x['Name'] for x in ps('list-managed-policies-in-permission-set')['AttachedManagedPolicies']]
            row['customerManagedCount']=len(ps('list-customer-managed-policy-references-in-permission-set')['CustomerManagedPolicyReferences'])
        except ValueError as e:out.setdefault('unreadable',[]).append(str(e))
def scan(call,args,digest):
    result=[]
    seen=set()
    extra=[]
    while True:
        page=call('describe-image-scan-findings',*args,'--image-id','imageDigest='+digest,'--no-paginate',*extra)
        require(page.get('registryId')==ACCOUNT and page.get('repositoryName')==args[3] and page['imageId']['imageDigest']==digest,'scan-binding')
        f=page.get('imageScanFindings',{})
        result.append(dict(status=page['imageScanStatus']['status'],counts=f.get('findingSeverityCounts'),completed=f.get('imageScanCompletedAt'),
            updated=f.get('vulnerabilitySourceUpdatedAt'),enhanced=bool(f.get('enhancedFindings')),
            blockers=[(x.get('severity'),x.get('name')) for x in f.get('findings',[]) if x.get('severity') not in ('INFORMATIONAL','LOW','MEDIUM')],
            packages=[dict(id=x.get('name'),severity=x.get('severity'),attributes={a['key']:a.get('value') for a in x.get('attributes',[]) if a.get('key') in ('package_name','package_version','fixed_in_version')}) for x in f.get('findings',[]) if x.get('severity') not in ('INFORMATIONAL','LOW','MEDIUM')]))
        t=page.get('nextToken')
        if not t:return result
        require(t not in seen and len(seen)<100,'scan-pagination')
        seen.add(t)
        extra=['--cli-input-json',json.dumps({'nextToken':t})]
def inspect(call,m,n,listing=None):
    name='mk-aws-stg/'+n
    args=['--registry-id',ACCOUNT,'--repository-name',name]
    expected=m['images'][n]['manifest']
    r=dict(component=n,expected=expected)
    try:
        data=listing if listing is not None else call('describe-images',*args)
        rows=data['imageDetails']
        require(not data.get('nextToken') and all(x['registryId']==ACCOUNT and x['repositoryName']==name for x in rows),'image-binding')
        r['images']=[dict(digest=x['imageDigest'],tags=x.get('imageTags',[]),pushed=x.get('imagePushedAt'),media=x.get('imageManifestMediaType')) for x in rows]
        matched=[x for x in rows if x['imageDigest']==expected or m['revision'] in x.get('imageTags',[])]
        if not matched:return dict(r,state='absent')
        r['state']='exact' if len(matched)==1 and matched[0]['imageDigest']==expected and matched[0].get('imageTags')==[m['revision']] and matched[0].get('imageManifestMediaType')=='application/vnd.oci.image.manifest.v1+json' else 'conflict'
        if not any(x['imageDigest']==expected for x in rows):return r
    except ValueError as e:r['listError']=str(e)
    try:r['scanPages']=scan(call,args,expected)
    except ValueError as e:r['scanError']=str(e)
    try:
        got=call('batch-get-image',*args,'--image-ids','imageDigest='+expected)
        require(not got.get('failures') and len(got['images'])==1,'manifest-unavailable')
        img=got['images'][0]
        require(img['registryId']==ACCOUNT and img['repositoryName']==name and img['imageId']['imageDigest']==expected and 'sha256:'+sha(img['imageManifest'].encode())==expected,'manifest-digest')
        doc=json.loads(img['imageManifest'])
        require(doc['config']['digest']==m['images'][n]['config'],'config-digest')
        r['layers']=[x['digest'] for x in doc['layers']]
        r['config']=doc['config']['digest']
        r['manifestVerified']=True
        blobs=sorted(set(r['layers']+[r['config']]))
        r['availability']={}
        for i in range(0,len(blobs),100):
            batch=blobs[i:i+100]
            check=call('batch-check-layer-availability',*args,'--layer-digests',*batch)
            require(not check.get('failures') and sorted(x['layerDigest'] for x in check['layers'])==batch,'layer-response')
            r['availability'].update({x['layerDigest']:x['layerAvailability'] for x in check['layers']})
    except ValueError as e:r['layerError' if r.get('manifestVerified') else 'manifestError']=str(e)
    return r
def inventory(call,m,listing):
    data={}
    names=['mk-aws-stg/'+n for n in sorted(m['images'])]
    try:
        repos=call('describe-repositories','--registry-id',ACCOUNT,'--repository-names',*names)['repositories']
        require(sorted(x['repositoryName'] for x in repos)==names and all(x['registryId']==ACCOUNT for x in repos),'repository-set')
        data['repositories']={x['repositoryName']:[x['imageTagMutability'],x['imageScanningConfiguration']['scanOnPush'],x['encryptionConfiguration']['encryptionType']] for x in repos}
    except ValueError as e:data['repositoryError']=str(e)
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        data['rows']=list(pool.map(lambda n:inspect(call,m,n,listing if n=='auth' else None),sorted(m['images'])))
    return data
def check(out,profile,arn,m,config=None):
    def call(action,*args):return aws(profile,'ecr',action,*args,config=config)
    try:
        who=aws(profile,'sts','get-caller-identity',config=config)['Arn']
        require(re.fullmatch(arn,who),'identity-mismatch')
        listing=call('describe-images','--registry-id',ACCOUNT,'--repository-name','mk-aws-stg/auth')
        out['inventory']=inventory(call,m,listing)
        out['identity']=who
        return True
    except ValueError as e:
        out['checks'][profile]=str(e)
        return False
def main():
    os.umask(0o077)
    raw=(HERE.parent/'security/retained-50335977929.json').read_bytes()
    require(sha(raw)==PIN,'candidate')
    m=json.loads(raw)
    out=dict(account=ACCOUNT,region=REGION,candidate=PIN,checks={},sets={})
    if not check(out,'mk-preview',re.escape(OP),m):
        try:discover(out['sets'])
        except ValueError as e:out['managementRead']=str(e)
        cfg=configparser.RawConfigParser()
        cfg.read(Path.home()/'.aws/config')
        section='profile mk-preview'
        session=cfg.get(section,'sso_session',fallback='')
        if re.fullmatch('[A-Za-z0-9_.-]+',session) and cfg.has_section('sso-session '+session):
            portal=cfg['sso-session '+session]
            if portal.get('sso_region')==REGION and portal.get('sso_start_url','').rstrip('/')=='https://d-9c67b9af5f.awsapps.com/start':
                for role in [READER,'MatrixKeepWindowAudit']:
                    info=out['sets'].get(role,{})
                    if role!=READER and not (info.get('operator') and set(ACTIONS[:4])<=set(info.get('inlineActionHintsOnly',{}).get('Allow',[]))):continue
                    if info.get('operator') is False:continue
                    if role==READER and not info and sys.argv[1:]!=["--assigned-reader"]:continue
                    with tempfile.TemporaryDirectory() as folder:
                        f=Path(folder)/'config'
                        tmp=configparser.RawConfigParser()
                        tmp['sso-session '+session]=dict(sso_region=REGION,sso_start_url=portal['sso_start_url'],sso_registration_scopes='sso:account:access')
                        tmp['profile mk-audit-read']=dict(sso_session=session,sso_account_id=ACCOUNT,sso_role_name=role,region=REGION)
                        with f.open('x') as stream:tmp.write(stream)
                        if check(out,'mk-audit-read',f'arn:aws:sts::{ACCOUNT}:assumed-role/AWSReservedSSO_{role}_[a-f0-9]{{16}}/matrixkeep-operator',m,f):break
    out['observedUTC']=datetime.now(timezone.utc).isoformat()
    dest=Path(tempfile.mkdtemp(dir=Path.home(),prefix='mk-ecr-access-'))/'readback.json'
    dest.write_text(json.dumps(out,sort_keys=True,indent=2))
    print('Access evidence',out['checks'],out.get('managementRead',''),out['sets'])
    for x in out.get('inventory',{}).get('rows',[]):
        print(x['component'],x.get('state','unknown'),[p['status'] for p in x.get('scanPages',[])],{k:v for k,v in x.items() if k.endswith('Error')})
    print('Read-only report',dest)
if __name__=='__main__':main()
