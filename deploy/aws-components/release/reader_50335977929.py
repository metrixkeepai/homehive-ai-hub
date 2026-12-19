"""Owner Mac. Copy the pinned policy and collect ECR metadata as the dedicated reader."""
import configparser, json, os, re, subprocess, sys, tempfile, time
from datetime import datetime,timezone
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
import staging_readback as r

POLICY='df3dc014c0ec70d167374160f05013a6e4a5cfc78850469e1817e511afdfdcd8'
END='2026-12-20T07:05:00+00:00'
PORTAL='https://d-9c67b9af5f.awsapps.com/start'
PROFILE='mk-audit-read'
ARN=rf'arn:aws:sts::{r.ACCOUNT}:assumed-role/AWSReservedSSO_{r.READER}_[0-9a-f]{{16}}/matrixkeep-operator'

def valid():
    r.require(datetime.now(timezone.utc)<datetime.fromisoformat(END),'reader-policy-expired')
def config(home,path):
    c=configparser.RawConfigParser()
    c.read(home/'.aws/config')
    p=c['profile mk-preview']
    r.require(p.get('sso_account_id')==r.ACCOUNT and p.get('sso_role_name')=='MatrixKeepStagingOperator','operator-config')
    session=p.get('sso_session','')
    portal=c['sso-session '+session] if session else p
    r.require(portal.get('sso_region')==r.REGION and portal.get('sso_start_url','').rstrip('/#')==PORTAL,'portal-config')
    session=session or 'mk-temporary-ecr-reader'
    r.require(re.fullmatch('[A-Za-z0-9_.-]+',session),'session-name')
    tmp=configparser.RawConfigParser()
    tmp['sso-session '+session]=dict(sso_region=r.REGION,sso_start_url=portal['sso_start_url'],sso_registration_scopes='sso:account:access')
    tmp['profile '+PROFILE]=dict(sso_session=session,sso_account_id=r.ACCOUNT,sso_role_name=r.READER,region=r.REGION)
    with path.open('x') as stream:tmp.write(stream)
def login(cfg):
    env={k:v for k,v in os.environ.items() if k in ('HOME','PATH','LANG','TMPDIR')}
    env.update(AWS_CONFIG_FILE=str(cfg),AWS_SHARED_CREDENTIALS_FILE=os.devnull,AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true')
    print('Use a private browser as matrixkeep-operator. Never share your code.',flush=True)
    subprocess.run(['aws','--profile',PROFILE,'--region',r.REGION,'sso','login','--use-device-code','--no-browser'],env=env,timeout=300,check=True)
def collect(cfg,m):
    valid()
    for attempt in range(5):
        try:
            who=r.aws(PROFILE,'sts','get-caller-identity',config=cfg)['Arn']
            break
        except ValueError as e:
            if str(e)=='session-unavailable' and attempt==0:
                login(cfg)
            elif str(e) in ('ForbiddenException','AccessDeniedException','UnauthorizedException') and attempt<4:
                time.sleep(5)
            else:raise
    r.require(re.fullmatch(ARN,who),'unexpected-reader-identity')
    def call(action,*args):
        valid()
        return r.aws(PROFILE,'ecr',action,*args,config=cfg)
    data=r.inventory(call,m,None)
    return dict(identity=who,account=r.ACCOUNT,region=r.REGION,policySHA256=POLICY,candidate=r.PIN,
                observedUTC=datetime.now(timezone.utc).isoformat(),inventory=data,publicationReceipt=False)
def main():
    os.umask(0o077)
    valid()
    policy=(r.HERE/'staging-ecr-read-only.json').read_bytes()
    raw=(r.HERE.parent/'security/retained-50335977929.json').read_bytes()
    r.require(r.sha(policy)==POLICY and r.sha(raw)==r.PIN,'reviewed-files-changed')
    home=Path.home()
    with tempfile.TemporaryDirectory(dir=home,prefix='.mk-reader-') as tmp:
        cfg=Path(tmp)/'config'
        config(home,cfg)
        subprocess.run(['/usr/bin/pbcopy'],input=policy,check=True)
        print('Verified inline policy copied to clipboard. Permission set:',r.READER,flush=True)
        if input('After the staging assignment succeeds, type READ and press Return: ')!='READ':return
        try:
            report=collect(cfg,json.loads(raw))
            dest=Path(tempfile.mkdtemp(dir=home,prefix='mk-registry-'))/'ecr-50335977929.json'
            dest.write_text(json.dumps(report,sort_keys=True,indent=2))
            for row in report['inventory']['rows']:
                print(row['component'],row.get('state','unknown'),[x['status'] for x in row.get('scanPages',[])],
                      {k:v for k,v in row.items() if k.endswith('Error')})
            print('Registry evidence only. File:',dest)
            subprocess.run(['/usr/bin/open','-R',str(dest)],check=False)
        finally:
            print('Remove only MatrixKeepECRRead50335977929 from matrixkeep-operator in staging now.')
if __name__=='__main__':
    try:main()
    except (ValueError,KeyError,subprocess.SubprocessError,OSError,configparser.Error) as exc:
        print('Stopped:',str(exc) if type(exc)==ValueError and re.fullmatch('[A-Za-z0-9 /_-]{1,90}',str(exc)) else type(exc).__name__)
        sys.exit(1)
