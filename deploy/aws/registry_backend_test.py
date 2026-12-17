"""Credential-free loopback S3/STS regression for the signed CLI and provider."""
import os,tempfile,subprocess,json,threading,urllib.parse
from pathlib import Path
from registry_cli_test import HTTPServer,Identity,fixture_root
from registry_gate import BUCKET,KEY,LOCK,backend,plan_args,locked_review,require

class Store(Identity):
    def send(self,body=b'',code=200,kind='application/xml'):
        self.send_response(code)
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Content-Type',kind)
        self.send_header('ETag','"00000000000000000000000000000000"')
        self.end_headers()
        if self.command!='HEAD':self.wfile.write(body)
    def key(self):
        require('Credential=state/' in self.headers['Authorization'],'Provider accessed backend')
        path=urllib.parse.unquote(self.path.split('?')[0])
        require(path.startswith('/'+BUCKET),'Bucket')
        return path[len(BUCKET)+1:].strip('/')
    def do_GET(self):
        k=self.key()
        if not k:
            self.send(b'<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>')
        elif k in self.server.store:self.send(self.server.store[k],kind='application/json')
        else:self.send(b'<Error><Code>NoSuchKey</Code></Error>',404)
    do_HEAD=do_GET
    def do_PUT(self):
        k=self.key()
        require((k==LOCK or (k==KEY and self.server.applying and LOCK in self.server.store)) and self.headers.get('x-amz-server-side-encryption')=='AES256','Invalid write')
        if k==LOCK:
            require(self.headers.get('If-None-Match')=='*','Not conditional')
            if k in self.server.store:
                self.send(b'<Error><Code>PreconditionFailed</Code></Error>',412)
                return
        self.server.store[k]=self.rfile.read(int(self.headers['Content-Length']))
        self.server.events.append(('put',k))
        self.send()
    def do_DELETE(self):
        k=self.key()
        require(k==LOCK,'State deletion')
        del self.server.store[k]
        self.server.events.append(('delete',k))
        self.send(code=204)
    def do_POST(self):
        if self.headers.get('X-Amz-Target'):
            import offline_ecr
            return offline_ecr.handle(self)
        if 'Credential=deploy/' in self.headers['Authorization']:self.server.provider=True
        super().do_POST()

def main():
    base=Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(dir='/tmp') as tmp,HTTPServer(('127.0.0.1',0),Store) as server:
        server.repos={}
        server.applying=False
        server.count=0
        server.reject=server.provider=False
        server.store={}
        server.events=[]
        threading.Thread(target=server.serve_forever,daemon=True).start()
        work=fixture_root(base,tmp)
        url='http://127.0.0.1:'+str(server.server_port)
        for f in [*base.glob('*.tf'),base/'.terraform.lock.hcl']:
            data=f.read_text().replace('provider "aws" {','provider "aws" {\n  endpoints {\n    ecr = "'+url+'"\n    sts = "'+url+'"\n  }')
            (work/f.name).write_text(data)
        creds=work/'sessions'
        creds.write_text(''.join(f'[{p}]\naws_access_key_id={k}\naws_secret_access_key=fixture\naws_session_token=fixture\n' for p,k in [('default','deploy'),('mk-state','state')]))
        env=dict(PATH=os.environ['PATH'],HOME=tmp,TMPDIR=tmp,AWS_CONFIG_FILE=os.devnull,
            AWS_SHARED_CREDENTIALS_FILE=str(creds),AWS_EC2_METADATA_DISABLED='true',CHECKPOINT_DISABLE='1',
            AWS_REGION='eu-west-2',AWS_DEFAULT_REGION='eu-west-2',HTTPS_PROXY='http://127.0.0.1:1',
            HTTP_PROXY='http://127.0.0.1:1',NO_PROXY='127.0.0.1')
        def tf(*args):
            p=subprocess.run(['terraform',*args],env=env,cwd=work,capture_output=True,timeout=120)
            if p.returncode:raise RuntimeError((p.stderr+p.stdout)[-1600:])
            return p.stdout
        tf('init','-input=false','-lockfile=readonly','-backend-config=profile=mk-state','-no-color',
           '-backend-config=endpoints={s3="'+url+'",sts="'+url+'"}','-backend-config=use_path_style=true',
           '-plugin-dir='+str(base/'.terraform/providers'))
        backend(json.loads((work/'.terraform/terraform.tfstate').read_bytes()))
        tf(*plan_args())
        result=json.loads(tf('show','-json','registry.tfplan'))
        require(len(locked_review(result))==10 and server.provider,'Invalid plan')
        require(server.events==[('put',LOCK),('delete',LOCK)] and not server.store,'Lock lifecycle')
        print('PASS isolated S3 conditional encrypted lock only, separate provider, ten immutable AES256 creates',server.events)
        from registry_window import check_plan
        from registry_execute import state_receipt
        import shutil
        shutil.rmtree(work/'.terraform')
        plugin='-plugin-dir='+str(base/'.terraform/providers')
        tf('init','-backend=false','-input=false','-lockfile=readonly',plugin)
        check_plan(json.loads(tf('show','-json','registry.tfplan')))
        tf('init','-input=false','-lockfile=readonly','-backend-config=profile=mk-state','-no-color',
           '-backend-config=endpoints={s3="'+url+'",sts="'+url+'"}','-backend-config=use_path_style=true',plugin)
        server.applying=True
        tf('apply','-input=false','-parallelism=2','-lock=true','-lock-timeout=5s','-no-color','registry.tfplan')
        state_receipt(json.loads(tf('state','pull')))
        require(list(server.store)==[KEY] and len(server.repos)==10,'Unexpected backend result')
        print('PASS loopback saved plan re-open, 10 exact creates, protected state and lock release')
        server.shutdown()
if __name__=='__main__':main()
