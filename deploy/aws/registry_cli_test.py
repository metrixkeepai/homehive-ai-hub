"""Offline CLI integration. Synthetic STS only. Never import this into owner planning."""
import hashlib,json,os,platform,subprocess,sys,tempfile,threading
from http.server import BaseHTTPRequestHandler,HTTPServer
from pathlib import Path
from first_plan import local_preview,plan_args,command
from safe_diagnostics import Stop
from registry_review import review

class Identity(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_POST(self):
        data=self.rfile.read(int(self.headers['Content-Length']))
        if b'Action=GetCallerIdentity' not in data:
            self.send_error(400)
            return
        self.server.count+=1
        xml=b'''<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
        <GetCallerIdentityResult><UserId>TEST:offline</UserId><Account>093466102726</Account>
        <Arn>arn:aws:sts::093466102726:assumed-role/mk-aws-stg-deploy/registry-review-0123456789ab</Arn>
        </GetCallerIdentityResult><ResponseMetadata><RequestId>test</RequestId></ResponseMetadata>
        </GetCallerIdentityResponse>'''
        if self.server.reject:
            xml=xml.replace(b'mk-aws-stg-deploy',b'wrong-role')
        self.send_response(200)
        self.send_header('Content-Type','text/xml')
        self.send_header('Content-Length',str(len(xml)))
        self.end_headers()
        self.wfile.write(xml)

def fixture_root(base,tmp):
    # Mirror local module paths inside the disposable test directory. Never
    # copy a provider cache, state file or any untracked test secret.
    root=Path(tmp)/'aws'
    root.mkdir()
    for module in (Path('aws-components/dispatch'), Path('aws-components/readiness/edge')):
        target=root.parent/module
        target.mkdir(parents=True)
        for f in (base.parent/module).glob('*.tf'):
            (target/f.name).write_bytes(f.read_bytes())
    return root

def main(legacy=False,direct=False):
    base=Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix="mkt-",dir="/tmp") as tmp, HTTPServer(('127.0.0.1',0),Identity) as server:
        server.count=0
        server.reject=False
        threading.Thread(target=server.serve_forever,daemon=True).start()
        d=fixture_root(base,tmp)
        env=dict(PATH=os.environ['PATH'],HOME=tmp,TMPDIR=tmp,AWS_CONFIG_FILE=os.devnull,AWS_SHARED_CREDENTIALS_FILE=os.devnull,AWS_STS_REGIONAL_ENDPOINTS='regional',AWS_REGION='eu-west-2',AWS_DEFAULT_REGION='eu-west-2',
                 AWS_ACCESS_KEY_ID='offline',AWS_SECRET_ACCESS_KEY='offline',AWS_SESSION_TOKEN='offline',
                 AWS_EC2_METADATA_DISABLED='true',CHECKPOINT_DISABLE='1',TF_IN_AUTOMATION='true')
        for f in [*base.glob('*.tf'),base/'.terraform.lock.hcl']:
            data=f.read_bytes()
            if legacy and f.name=='.terraform.lock.hcl':
                data=subprocess.check_output(['git','show','8e0f9c8ddbbe70747d6548eb4a678453afd55fa9:deploy/aws/.terraform.lock.hcl'],cwd=base)
                if hashlib.sha256(data).hexdigest()!='6e189db9735b171d00a70610fd6822e8aac8a2f82ace9a7879185c4d793f24f0':
                    raise ValueError('Unexpected historical lock')
            if f.name=='foundation.tf':
                data=local_preview(data).replace(b'provider "aws" {',('provider "aws" {\n  endpoints { sts = "http://127.0.0.1:%s" }'%server.server_port).encode())
            (d/f.name).write_bytes(data)
        def tf(*args):
            return subprocess.check_output(['terraform',*args],cwd=d,env=env)
        lock=d/'.terraform.lock.hcl'
        before=lock.read_bytes()
        source=[] if direct else ['-plugin-dir='+str(base/'.terraform/providers')]
        init=tf('init','-input=false','-lockfile=readonly','-no-color',*source)
        if direct and b'6.75.0 (signed by HashiCorp)' not in init:
            raise ValueError('AWS provider signature not verified')
        if before!=lock.read_bytes():raise ValueError('Lock changed during readonly install')
        print('PASS readonly init',platform.system(),platform.machine(),'historical' if legacy else 'current')
        if direct:print('Verified AWS 6.75.0 signed by HashiCorp')
        env.update(HTTPS_PROXY='http://127.0.0.1:1',HTTP_PROXY='http://127.0.0.1:1',NO_PROXY='127.0.0.1')
        if legacy:
            try:
                command(['terraform',*plan_args()],env,d)
            except Stop as failure:
                issues=failure.payload['diagnostics']
                print('Historical lock control:',issues)
                if server.count or not any(i['fingerprint']=='576896074bcce0c3' and i['category']=='provider-content-mismatch' for i in issues):
                    raise AssertionError('Historical failure fingerprint differs')
                print('PASS reproduced owner fingerprint 576896074bcce0c3 before STS, calls:',server.count)
                server.shutdown()
                return
            raise AssertionError('Historical failure did not reproduce')
        tf(*plan_args())
        plan=json.loads(tf('show','-json','registry.tfplan'))
        if not server.count or len(review(plan))!=10:raise ValueError('CLI plan did not pass review')
        print('PASS offline real provider / local STS / 10 create-only repositories')
        server.reject=True
        (d/'registry.tfplan').unlink()
        try:
            command(['terraform',*plan_args()],env,d)
        except Stop as failure:
            issues=failure.payload['diagnostics']
            if not any(i['category']=='identity-rejected' and i.get('source','').startswith('tasks.tf:') for i in issues):
                raise AssertionError(failure.payload)
            if 'wrong-role' in json.dumps(failure.payload):raise AssertionError('Identity leaked')
            print('PASS real Terraform plan rejection with sanitized precondition and source line')
        else:
            raise AssertionError('Wrong identity accepted')
        server.shutdown()
if __name__=='__main__':
    if sys.argv[1:]==['--darwin-arm64']:
        if (platform.system(),platform.machine())!=('Darwin','arm64'):
            raise SystemExit('Require native Apple Silicon')
        main(direct=True)
        main(legacy=True,direct=True)
    else:main()
