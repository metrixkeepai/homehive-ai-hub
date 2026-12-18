"""Prepare a private, read-only review packet for a single operator request. Never approve a job."""
import json,sys,subprocess,os,re
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
import publication_review as p

REPO='metrixkeepai/homehive-ai-hub'
BRANCH='feature/aws-staging-native'
PATH='deploy/aws-components/release/publication-request-50335977929-r3.json'
FLOW='.github/workflows/aws-exact-publication-50335977929.yml'
PIN='a601deb4f77c84bd7e88925f2504664d0f37b4685b05ff5f647b42d86a89c8ed'

def gh(path):
    return p.unpack(subprocess.check_output(['gh','api','--hostname','github.com',path],
                                           stderr=subprocess.DEVNULL,timeout=45))
def api(path):return gh('repos/'+REPO+'/'+path)
def require(value):p.require(value,'Publication request rejected')
def verify_request(base,run):
    require(re.fullmatch('[0-9a-f]{40}',base) and re.fullmatch('[1-9][0-9]{7,15}',run))
    require(gh('user')['id']==340979120)
    item=api('actions/runs/'+run)
    sha=item['head_sha']
    require(item['id']==int(run) and item['status']=='waiting' and item['event']=='push'
        and item['actor']['id']==item['triggering_actor']['id']==96831922 and item['run_attempt']==1
        and item['path']==FLOW and item['head_branch']==BRANCH and item['repository']['id']==1414320559
        and item['head_repository']['id']==1414320559 and re.fullmatch('[a-f0-9]{40}',sha))
    require(api('git/ref/heads/'+BRANCH)['object']['sha']==sha)
    commit=api('commits/'+sha)
    parent,=commit['parents']
    change,=commit['files']
    require(commit['sha']==sha and parent['sha']==base and change['filename']==PATH and change['status']=='added')
    import base64
    file=api('contents/'+PATH+'?ref='+sha)
    require(file['sha']==change['sha'] and file['type']=='file' and file['size']<512)
    require(p.unpack(base64.b64decode(file['content']))==dict(account=p.ACCOUNT,region=p.REGION,record=PIN,
            purpose='publish-exact',release=p.RELEASE,validated='50375670975'))
    pending,=api('actions/runs/'+run+'/pending_deployments')
    require(pending['environment']['id']==30930926226 and pending['current_user_can_approve'] is True)
    env='environments/matrixkeep-aws-staging'
    info=api(env)
    rule,=[x for x in info['protection_rules'] if x['type']=='required_reviewers']
    user,=rule['reviewers']
    require(info['id']==30930926226 and rule['prevent_self_review'] is True
        and user['type']=='User' and user['reviewer']['id']==340979120
        and info['deployment_branch_policy']==dict(protected_branches=False,custom_branch_policies=True))
    branch,=api(env+'/deployment-branch-policies')['branch_policies']
    require(branch['type']=='branch' and branch['name']==BRANCH)
    for kind in ['secrets','variables']:require(api(env+'/'+kind)['total_count']==0)
    for artifact in ['17243478995','17244502451']:
        a=api('actions/artifacts/'+artifact)
        require(a['expired'] is False and str(a['workflow_run']['id'])==p.RELEASE)
    return sha

def main():
    os.umask(0o077)
    os.environ.pop('GH_DEBUG',None)
    run,base=sys.argv[1:]
    require(subprocess.check_output(['git','rev-parse','HEAD']).decode().strip()==base)
    sha=verify_request(base,run)
    now=p.datetime.now(p.timezone.utc)
    start=(now+p.timedelta(minutes=30)).replace(second=0,microsecond=0)
    archive={}
    report,opened=p.inspect(start,run,'open',None,now,archive=archive)
    require(not archive and not report["historicalPreviews"])
    report['archiveSHA256']=p.digest(archive)
    folder=Path.home()/('mk-publication-'+run+'-'+start.strftime('%Y%m%d%H%M%S'))
    folder.mkdir(mode=0o700)
    report.update(request=sha,client=base,restoreName=p.name('restore',start,run),path=folder.name)
    for name,value in [('preview-history',archive),('open',opened),('restore',p.original()),('review',report)]:
        with (folder/(name+'.json')).open('xb') as out:out.write(p.raw(value))
    print(json.dumps(report,indent=2))
if __name__=='__main__':
    try:main()
    except Exception:
        sys.exit('STOP. Check the pending publication request, expiry, original stack and mk-preview access. No AWS writes.')
