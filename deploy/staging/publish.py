"""Exactly one repair target. Never overwrite an existing immutable tag."""
import os,subprocess,tempfile,json,re
from pathlib import Path
from registry import ACCOUNT,REGION,REGISTRY,PIN,HERE,identity,retained,repositories,inspect,aws,need,sha,NAMES
def push(target):
    with tempfile.TemporaryDirectory() as temp:
        env=dict(os.environ,DOCKER_CONFIG=temp)
        key=subprocess.check_output(['aws','ecr','get-login-password','--region',REGION],timeout=30)
        subprocess.run(['docker','login','--username','AWS','--password-stdin',REGISTRY],input=key,env=env,check=True,timeout=30)
        subprocess.run(['docker','tag','mk-local/rest:review',target],env=env,check=True)
        out=subprocess.check_output(['docker','push',target],env=env,text=True,timeout=360)
        digest,=re.findall(r'digest: (sha256:[0-9a-f]{64})',out)
        return digest
def release():
    req=json.loads((HERE/'request.json').read_bytes())
    repair=req['phase']=='prepare' and req.get('rest') is None
    identity('publish' if repair else 'plan')
    if not repair:
        prior=json.loads(Path('prior.json').read_bytes())
        need(prior['source']==req['receiptSource'] and prior['run']==str(req['receiptRun']) and prior['candidate']==PIN and prior['digests']['rest']==req['rest'] and prior['repairTag']==req['repairTag'],'prior signed receipt')
    m=retained()
    repositories()
    data={}
    for n in NAMES:
        if n=='rest':continue
        item=m['images'][n]
        data[n]=inspect(n,m['revision'],item['manifest'])
        need(data[n]['config']==item['config'],n+' config')
    tag=req['repairTag']
    need(re.fullmatch('rest-[0-9a-f]{40}',tag),'unique revision required')
    repo='mk-aws-stg/rest'
    found=aws('ecr','describe-images','--registry-id',ACCOUNT,'--repository-name',repo,'--image-ids','imageTag='+tag)
    if repair:
        need(tag=='rest-'+req['base'],'repair tag binding')
        local=subprocess.check_output(['docker','image','inspect','mk-local/rest:review'],text=True)
        img,=json.loads(local)
        need(img['Architecture']=='amd64' and img['Os']=='linux' and img['Config']['Entrypoint']==['/bin/postgrest'] and img['Config']['User']=='65532:65532','repair metadata')
        need(img['Id']==Path('proof/rest-id.txt').read_text().strip(),'tested config')
        need(not found,'tag exists, use signed recovery evidence instead of pushing')
        digest=push(REGISTRY+'/'+repo+':'+tag)
    else:
        need(found and found['imageDetails'][0]['imageDigest']==req['rest'],'missing approved repair')
        digest=req['rest']
    need(digest!=m['images']['rest']['manifest'],'rejected REST digest')
    data['rest']=inspect('rest',tag,digest)
    if repair:need(data['rest']['config']==img['Id'],'published config differs')
    repositories()
    build=({f:sha(Path('proof',f).read_bytes()) for f in ['rest-id.txt','final.json','linked.cdx.json','linked.json','cabal.cdx.json']} if repair else prior['build'])
    record=dict(build=build,repairTag=tag,candidate=PIN,source=os.environ['GITHUB_SHA'],run=os.environ['GITHUB_RUN_ID'],phase=req['phase'],
        digests={n:v['expected'] for n,v in data.items()},images=data,deployAuthorized=False)
    Path('publication.json').write_text(json.dumps(record,sort_keys=True))
    print('Checked ten immutable manifests and scans',record['digests'])
if __name__=='__main__':release()
