"""One-use GitHub environment mailbox. Only public challenges and recipient ciphertext leave either endpoint."""
import warnings,base64,getpass,hashlib,io,json,os,re,signal,subprocess,sys,tempfile,time,zipfile,urllib.request,urllib.error
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from mac_channel import api,private,trusted_request,REPO
from one_use import valid,binding,wrap_after_authentication,APPROVED_PUBLISHERS,ENV,FLOW,REF
from transfer_check import record,parse,check,extract,provenance,verify
NAME='matrixkeep-aws-staging'
ROOT='environments/'+NAME
OP=96831922
OWNER=340979120
REQUEST={'release':'49964001365','purpose':'verify-only'}
def names(run):
    check(re.fullmatch('[1-9][0-9]{7,15}',run))
    return 'MK_READ_'+run,'MK_RESPONSE_'+run

def identity(r,run):
    check(r['id']==int(run) and r['run_attempt']==1 and r['event']=='push')
    check(r['actor']['id']==OP and r['triggering_actor']['id']==OP)
    check(r['repository']['id']==r['head_repository']['id']==1414320559)
    check(r['path']==FLOW[len(REPO)+1:] and 'refs/heads/'+r['head_branch']==REF)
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
    results=subprocess.check_output(['gh','api','--paginate','--slurp','repos/'+REPO+'/'+ROOT+'/'+kind+'?per_page=100'],stderr=subprocess.DEVNULL)
    pages=parse(results)
    check(pages and all(x['name']!=name for p in pages for x in p[kind]))

def remove(kind,name):
    try:
        github(['api','--method','DELETE','repos/'+REPO+'/'+ROOT+'/'+kind+'/'+name])
    except Exception:
        pass
    absent(kind,name)

def public_artifact(run,tmp):
    deadline=time.time()+1100
    while time.time()<deadline:
        path='actions/runs/'+run
        r=parse(api(path))
        identity(r,run)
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

def owner(base,run):
    secret,var=names(run)
    runpath='actions/runs/'+run
    r=parse(api(runpath))
    sha=identity(r,run)
    check(r['status']=='waiting')
    trusted_request(sha,base,REQUEST)
    pending,=parse(api(runpath+'/pending_deployments'))
    check(pending['environment']['id']==ENV and pending['current_user_can_approve'] is True)
    check(parse(api(ROOT))['id']==ENV)
    absent('secrets',secret)
    absent('variables',var)
    with tempfile.TemporaryDirectory(dir=Path.home()) as directory:
        tmp=Path(directory)
        proof=tmp/'proof.zip'
        proof.write_bytes(api('actions/artifacts/17074819595/zip'))
        provenance(proof)
        meta=parse(record())
        sealed=tmp/'matrixkeep.sealed'
        extract(Path.home()/'Downloads'/('sealed-oci-'+meta['revision']+'-1.zip'),sealed,meta)
        print('Validated request from MUHAMMEDYOOSUF:',sha,flush=True)
        check(sys.stdin.isatty())
        warnings.simplefilter('error',getpass.GetPassWarning)
        token=getpass.getpass('Temporary single-repo Environments read token only (hidden): ')
        check(re.fullmatch('github_pat_[A-Za-z0-9_]+',token))
        # Check access to this environment before the reviewer starts the job.
        # Never send the operator's normal gh credentials to the runner.
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self,*args): return None
        request=urllib.request.Request('https://api.github.com/repos/'+REPO+'/'+ROOT+'/variables?per_page=1',
            headers={'Authorization':'Bearer '+token})
        with urllib.request.build_opener(NoRedirect()).open(request,timeout=10) as reply:
            check(reply.status==200)
        del request
        clean=True
        posted=False
        secret_removed=False
        try:
            github(['secret','set',secret,'--repo',REPO,'--env',NAME],token.encode())
            del token
            print('Review validation only at https://github.com/'+REPO+'/actions/runs/'+run,flush=True)
            c,bundle=public_artifact(run,tmp)
            remove("secrets",secret)
            secret_removed=True
            valid(c,binding(record(),sha,run))
            verify()
            check(not APPROVED_PUBLISHERS)
            APPROVED_PUBLISHERS[sha,run]=OWNER
            packet=wrap_after_authentication(record(),sha,run,c,bundle,private,sealed)
            posted=True
            github(['api','--method','POST','repos/'+REPO+'/'+ROOT+'/variables','--input','-'],
                   json.dumps(dict(name=var,value=base64.b64encode(packet).decode())).encode())
            print('One encrypted response posted. Waiting for verified receipt.',flush=True)
            deadline=time.time()+600
            while time.time()<deadline:
                status=parse(api(runpath))
                check(identity(status,run)==sha)
                if status['status']=='completed':
                    jobs=parse(api(runpath+'/jobs'))['jobs']
                    check(status['conclusion']=='success' and
                          [j['conclusion'] for j in jobs if j['name']=='validate']==['success'])
                    print('Protected validation passed. No publication.')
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
            check(clean)
            print('Temporary environment entries absent.')

if __name__=='__main__':
    os.umask(0o077)
    signal.signal(signal.SIGTERM,lambda *_:sys.exit(1))
    signal.signal(signal.SIGHUP,lambda *_:sys.exit(1))
    try: owner(*sys.argv[1:])
    except (Exception,KeyboardInterrupt):
        sys.exit('STOP. Check run and cleanup. Revoke the temporary token. Do not retry uncertain operations.')
