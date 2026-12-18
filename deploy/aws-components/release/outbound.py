"""One-use GitHub environment mailbox. Only public challenges and recipient ciphertext leave either endpoint."""
import warnings,base64,getpass,hashlib,io,json,os,re,signal,subprocess,sys,tempfile,time,zipfile,urllib.request,urllib.error
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from mac_channel import api,private,trusted_request,REPO
from one_use import valid,binding,wrap_after_authentication,APPROVED_PUBLISHERS,ENV,FLOW,REF,PUBLISH_FLOW,RECORD
from transfer_check import record,parse,check,extract,provenance,verify
NAME='matrixkeep-aws-staging'
ROOT='environments/'+NAME
OP=96831922
OWNER=340979120
REQUEST={'release':'50335977929','purpose':'verify-only'}
PUBLICATION={'release':'50335977929','purpose':'publish-exact','record':RECORD,
             'account':'093466102726','region':'eu-west-2','validated':'50375670975'}
PUB_PATH='deploy/aws-components/release/publication-request-50335977929-r2.json'
def names(run):
    check(re.fullmatch('[1-9][0-9]{7,15}',run))
    return 'MK_READ_'+run,'MK_RESPONSE_'+run

def identity(r,run,flow=FLOW):
    check(flow in (FLOW,PUBLISH_FLOW))
    check(r['id']==int(run) and r['run_attempt']==1 and r['event']=='push')
    check(r['actor']['id']==OP and r['triggering_actor']['id']==OP)
    check(r['repository']['id']==r['head_repository']['id']==1414320559)
    check(r['path']==flow[len(REPO)+1:] and 'refs/heads/'+r['head_branch']==REF)
    check(re.fullmatch('[0-9a-f]{40}',r['head_sha']))
    return r['head_sha']

def read_response(run,challenge,token):
    name=names(run)[1]
    check(token.startswith('github_pat_'))
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args): return None
    opener=urllib.request.build_opener(NoRedirect())
    req=urllib.request.Request('https://api.github.com/repos/'+REPO+'/'+ROOT+'/variables/'+name,
            headers={'Authorization':'Bearer '+token,'Accept':'application/vnd.github+json'})
    while time.time()<challenge['expires']:
        try:
            with opener.open(req,timeout=10) as response:
                data=parse(response.read(8192))
            check(data['name']==name)
            packet=base64.b64decode(data['value'],validate=True)
            check(len(packet)==384 and time.time()<challenge['expires'])
            return packet
        except urllib.error.HTTPError as e:
            if e.code!=404: raise
            e.close()
            time.sleep(5)
    raise TimeoutError()

def github(args,data=b''):
    proc=subprocess.run(['gh',*args],input=data,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=40)
    check(proc.returncode==0)

def absent(kind,name):
    # Require positive list evidence; never treat an access error as absence.
    results=subprocess.check_output(['gh','api','--paginate','--slurp','repos/'+REPO+'/'+ROOT+'/'+kind+'?per_page=30'],stderr=subprocess.DEVNULL)
    pages=parse(results)
    check(pages and all(x['name']!=name for p in pages for x in p[kind]))

def remove(kind,name):
    try:
        github(['api','--method','DELETE','repos/'+REPO+'/'+ROOT+'/'+kind+'/'+name])
    except Exception:
        pass
    absent(kind,name)

def public_artifact(run,tmp,flow=FLOW,expected=None):
    deadline=time.time()+1100
    while time.time()<deadline:
        path='actions/runs/'+run
        r=parse(api(path))
        check(identity(r,run,flow)==expected or expected is None)
        check(r['status']!='completed')
        rows=[a for a in parse(api(path+'/artifacts'))['artifacts'] if a['name']=='recipient-'+run]
        if not rows:
            time.sleep(6)
            continue
        a,=rows
        check(a['workflow_run']['id']==int(run) and not a['expired'] and 0<a['size_in_bytes']<524288)
        blob=api('actions/artifacts/'+str(a['id'])+'/zip')
        check('sha256:'+hashlib.sha256(blob).hexdigest()==a['digest'])
        with zipfile.ZipFile(io.BytesIO(blob)) as z:
            check(sorted(z.namelist())==['bundle.json','recipient.json'] and all(i.file_size<262144 for i in z.infolist()))
            bundle=tmp/'proof.json'
            bundle.write_bytes(z.read('bundle.json'))
            data=z.read('recipient.json')
            c=parse(data)
            check(json.dumps(c,sort_keys=True).encode()==data)
            return c,bundle
    raise TimeoutError()

RECOVERY_RUN='50096010164'
REQUEST_SHA='b247dbb8a25f5865bb12ec227af2fa2530c39598'
REQUEST_PARENT='de7f06ba63ca3b5dfdaa83ccc83ae3372ae1a618'
stage='request validation'

def request_base(run,sha,client):
    if run!=RECOVERY_RUN: return client
    # The repaired Mac client is newer than the immutable waiting job.
    check(sha==REQUEST_SHA)
    check(subprocess.check_output(['git','rev-parse','HEAD','HEAD^','HEAD^^'],
          stderr=subprocess.DEVNULL).decode().splitlines()==[client,REQUEST_SHA,REQUEST_PARENT])
    return REQUEST_PARENT

def reader_check(token):
    global stage
    stage='reader format (paste just the new fine-grained token)'
    check(re.fullmatch(r'github_pat_[A-Za-z0-9_]+',token))
    # Native macOS TLS trust, no curlrc, no redirect, no token in argv or environment.
    for label,path in [('identity','user'),('environment','repos/'+REPO+'/'+ROOT+'/variables?per_page=1')]:
        stage='reader '+label+' transport'
        proc=subprocess.run(['/usr/bin/curl','-q','--silent','--proto','=https',
            '--connect-timeout','10','--max-time','25','--header','@-',
            '--write-out',r'\n%{http_code}','https://api.github.com/'+path],
            input=('Authorization: Bearer '+token+chr(10)).encode(),
            stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=30,env={'PATH':'/usr/bin:/bin'})
        if proc.returncode:
            stage+=' curl '+str(proc.returncode)
            raise ValueError()
        body,_,code=proc.stdout.rpartition(b'\n')
        check(re.fullmatch(rb'[0-9]{3}',code))
        stage='reader '+label+' HTTP '+code.decode()
        check(code==b'200')
        obj=parse(body)
        if label=='identity':
            stage='reader account mismatch'
            check(obj['id']==OWNER)
        else:
            stage='reader environment response'
            check(type(obj['total_count']) is int and obj['variables']==[] and obj['total_count']==0)

def waiting(run,sha,flow=FLOW):
    r=parse(api('actions/runs/'+run))
    check(identity(r,run,flow)==sha and r['status']=='waiting')
    pending,=parse(api('actions/runs/'+run+'/pending_deployments'))
    check(pending['environment']['id']==ENV and pending['current_user_can_approve'] is True)
    check(parse(api(ROOT))['id']==ENV)

def owner(base,run,mode="validate"):
    check(mode in ("validate","publish"))
    publishing=mode=="publish"
    flow=PUBLISH_FLOW if publishing else FLOW
    global stage
    secret,var=names(run)
    runpath='actions/runs/'+run
    r=parse(api(runpath))
    sha=identity(r,run,flow)
    check(r['status']=='waiting')
    if publishing:
        check(run!=RECOVERY_RUN and subprocess.check_output(
            ['git','rev-parse','HEAD']).decode().strip()==base)
        trusted_request(sha,base,PUBLICATION,PUB_PATH)
        check(parse(api('git/ref/heads/feature/aws-staging-native'))['object']['sha']==sha)
        from publication_review import EXPIRY
        END=EXPIRY.timestamp()
        check(time.time()+1500<END)
    else:
        trusted_request(sha,request_base(run,sha,base),REQUEST)
    waiting(run,sha,flow)
    stage='initial mailbox check'
    absent('secrets',secret)
    absent('variables',var)
    with tempfile.TemporaryDirectory(dir=Path.home()) as directory:
        stage='signed evidence and sealed archive binding'
        tmp=Path(directory)
        proof=tmp/'proof.zip'
        proof.write_bytes(api('actions/artifacts/17243478995/zip'))
        provenance(proof)
        meta=parse(record())
        sealed=tmp/'matrixkeep.sealed'
        extract(Path.home()/'.mk-50335977929-recovery'/'patched-50335977929.zip',sealed,meta)
        print('Validated request from MUHAMMEDYOOSUF:',sha,flush=True)
        check(sys.stdin.isatty())
        if publishing:
            stage='owner publication confirmation'
            phrase='PUBLISH 50335977929 '+run
            check(input('Only after reviewed IAM activation and explicit approval, type '+phrase+' > ')==phrase)
        warnings.simplefilter('error',getpass.GetPassWarning)
        stage='hidden token input'
        token=getpass.getpass('Temporary fine-grained Environments read token (hidden): ').strip()
        reader_check(token)
        stage='pre-write run and mailbox recheck'
        waiting(run,sha,flow)
        absent('secrets',secret)
        absent('variables',var)
        verify()
        clean=True
        posted=False
        secret_removed=False
        try:
            stage='protected reader secret installation'
            github(['secret','set',secret,'--repo',REPO,'--env',NAME],token.encode())
            del token
            stage='confirm waiting job and protected secret'
            waiting(run,sha,flow)
            check(parse(api(ROOT+'/secrets/'+secret))['name']==secret)
            stage='waiting for protected recipient'
            print(('Review ECR publication at ' if publishing else 'Review validation only at ')+'https://github.com/'+REPO+'/actions/runs/'+run,flush=True)
            c,bundle=public_artifact(run,tmp,flow,sha)
            remove("secrets",secret)
            secret_removed=True
            stage="signed recipient and local wrap"
            valid(c,binding(record(),sha,run,flow))
            verify()
            check(not APPROVED_PUBLISHERS)
            APPROVED_PUBLISHERS[sha,run]=OWNER
            packet=wrap_after_authentication(record(),sha,run,c,bundle,private,sealed,flow)
            stage="encrypted response write"
            posted=True
            github(['api','--method','POST','repos/'+REPO+'/'+ROOT+'/variables','--input','-'],
                   json.dumps(dict(name=var,value=base64.b64encode(packet).decode())).encode())
            print('One encrypted response posted. Waiting for verified receipt.',flush=True)
            stage='hosted validation receipt'
            deadline=time.time()+(1200 if publishing else 600)
            while time.time()<deadline:
                status=parse(api(runpath))
                check(identity(status,run,flow)==sha)
                if status['status']=='completed':
                    jobs=parse(api(runpath+'/jobs'))['jobs']
                    check(status['conclusion']=='success' and
                          [j['conclusion'] for j in jobs if j['name']==mode]==['success'])
                    print('Publication job passed. Confirm restoration and signed receipt.' if publishing else 'Protected validation passed. No publication.')
                    break
                time.sleep(6)
            else: raise TimeoutError()
        finally:
            APPROVED_PUBLISHERS.clear()
            for kind,name in [('variables',var),('secrets',secret)]:
                if kind=='variables' and not posted: continue
                if kind=='secrets' and secret_removed: continue
                try: remove(kind,name)
                except Exception:
                    clean=False
                    print('Check and remove in environment settings:',name,flush=True)
            print('Revoke the temporary token now at https://github.com/settings/personal-access-tokens',flush=True)
            if not clean: stage="mailbox cleanup incomplete"
            check(clean)
            print('Temporary environment entries absent.')

if __name__=='__main__':
    os.environ.pop("GH_DEBUG",None)
    os.umask(0o077)
    signal.signal(signal.SIGTERM,lambda *_:sys.exit(1))
    signal.signal(signal.SIGHUP,lambda *_:sys.exit(1))
    try: owner(*sys.argv[1:])
    except (Exception,KeyboardInterrupt):
        sys.exit('STOP at '+stage+'. Check run and cleanup. Revoke the temporary token. Do not retry uncertain operations.')
