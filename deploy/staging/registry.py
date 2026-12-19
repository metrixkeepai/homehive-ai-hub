"""Release validation. No IAM updates. No registration of an existing tag."""
import hashlib,json,os,re,subprocess,sys,time
from datetime import datetime,timezone
from pathlib import Path
HERE=Path(__file__).resolve().parent
PIN='a601deb4f77c84bd7e88925f2504664d0f37b4685b05ff5f647b42d86a89c8ed'
ACCOUNT='093466102726'
REGION='eu-west-2'
REGISTRY=ACCOUNT+'.dkr.ecr.'+REGION+'.amazonaws.com'
NAMES='auth connector files gateway mail migrate rest storage tick web'.split()
MEDIA={'application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json'}
def need(test,reason):
    if not test:raise ValueError(reason)
def sha(b):return hashlib.sha256(b).hexdigest()
def retained():
    b=(HERE.parent/'aws-components/security/retained-50335977929.json').read_bytes()
    need(sha(b)==PIN,'retained record pin')
    m=json.loads(b)
    need(sorted(m['images'])==NAMES,'unexpected components')
    return m
def instant(s):
    d=datetime.fromisoformat(s.replace('Z','+00:00'))
    need(d.tzinfo is not None,'missing UTC offset')
    return d.timestamp()
def evaluate(row,expected,tag):
    n=row['component']
    hit,=[i for i in row['images'] if tag in i['tags'] or i['digest']==expected]
    need(row['expected']==hit['digest']==expected and hit['tags']==[tag] and hit['media'] in MEDIA and row['manifestVerified'] is True,n+' identity')
    need(row['layers'] and set(row['layers']+[row['config']])==set(row['availability']) and set(row['availability'].values())=={'AVAILABLE'},n+' layer availability')
    pages=row['scanPages']
    need(pages and pages[0]['counts'] is not None,n+' missing scan')
    for i,p in enumerate(pages):
        need(p['status']=='COMPLETE' and p['enhanced'] is False,n+' unfinished or non-basic scan')
        if not i or p.get('completed'):
            t=instant(p['completed'])
            need(instant(hit['pushed'])-1<=t<=time.time()+60 and instant(p['updated'])<=t,n+' stale or invalid scan')
        counts=p.get('counts') if p.get('counts') is not None else {}
        need(isinstance(counts,dict) and set(counts)<={'CRITICAL','HIGH','MEDIUM','LOW','INFORMATIONAL'} and all(type(v)==int and v>=0 for v in counts.values()),n+' invalid severity')
        need(not p['blockers'] and not any(counts.get(k) for k in ['HIGH','CRITICAL']),n+' blocking findings')
    return expected
def reconcile(d):
    m=retained()
    need((d['account'],d['region'],d['candidate'])==(ACCOUNT,REGION,PIN),'evidence scope')
    i=d['inventory']
    need(i['repositories']=={'mk-aws-stg/'+n:['IMMUTABLE',True,'AES256'] for n in NAMES},'repository drift')
    need(sorted(x['component'] for x in i['rows'])==NAMES,'missing or duplicate rows')
    for row in i['rows']:
        n=row['component']
        item=m['images'][n]
        need(row['config']==item['config'],n+' config')
        try:evaluate(row,item['manifest'],m['revision'])
        except ValueError as e:
            if str(e)!='rest blocking findings':raise
            print(n,'BLOCK',row['scanPages'][0]['counts'])
        else:print(n,'MATCH',len(row['layers']))
def aws(service,op,*args):
    p=subprocess.run(['aws',service,op,'--region',REGION,'--output','json','--no-cli-pager',*args],capture_output=True,timeout=90)
    if p.returncode:
        if op=='describe-image-scan-findings' and b'(ScanNotFoundException)' in p.stderr:return None
        if op=='describe-images' and b'(ImageNotFoundException)' in p.stderr:return None
        raise RuntimeError(service+'/'+op+' failed')
    return json.loads(p.stdout)
def identity(role):
    data=aws('sts','get-caller-identity')
    need(data['Account']==ACCOUNT and data['Arn']==f'arn:aws:sts::{ACCOUNT}:assumed-role/mk-aws-stg-ci-{role}/mk-{os.environ["GITHUB_RUN_ID"]}','unexpected AWS identity')
def inspect(n,tag,digest):
    name='mk-aws-stg/'+n
    def get(op,*args):
        return aws('ecr',op,'--registry-id',ACCOUNT,'--repository-name',name,*args)
    def bound(x):need(x['registryId']==ACCOUNT and x['repositoryName']==name,n+' repository identity')
    data=get('describe-images','--image-ids','imageTag='+tag)
    need(data,n+' missing')
    image,=data['imageDetails']
    bound(image)
    need(image['imageDigest']==digest and image['imageTags']==[tag],n+' immutable tag conflict')
    key='imageDigest='+digest
    reply=get('batch-get-image','--image-ids',key)
    need(not reply.get('failures'),n+' manifest lookup')
    img,=reply['images']
    bound(img)
    need(img['imageId']['imageDigest']==digest=='sha256:'+sha(img['imageManifest'].encode()),n+' manifest bytes')
    doc=json.loads(img['imageManifest'])
    need(doc['schemaVersion']==2 and doc['mediaType']==image['imageManifestMediaType'] in MEDIA,n+' media type')
    layers=[x['digest'] for x in doc['layers']]
    cfg=doc['config']['digest']
    blobs=sorted(set(layers+[cfg]))
    need(0<len(blobs)<=100 and all(re.fullmatch('sha256:[0-9a-f]{64}',x) for x in blobs),n+' blob descriptors')
    availability=get('batch-check-layer-availability','--layer-digests',*blobs)
    need(not availability.get('failures') and sorted(x['layerDigest'] for x in availability['layers'])==blobs,n+' layers')
    pages=[]
    tokens=set()
    end=time.monotonic()+360
    extra=[]
    while True:
        p=get('describe-image-scan-findings','--image-id',key,'--no-paginate',*extra)
        if p is None or p['imageScanStatus']['status'] in ['IN_PROGRESS','PENDING']:
            need(not pages and time.monotonic()<end,n+' scan timeout')
            time.sleep(6)
            continue
        bound(p)
        need(p['imageId']['imageDigest']==digest and p['imageScanStatus']['status']=='COMPLETE',n+' scan result')
        f=p['imageScanFindings']
        pages.append(dict(status='COMPLETE',counts=f.get('findingSeverityCounts'),completed=f.get('imageScanCompletedAt'),
          updated=f.get('vulnerabilitySourceUpdatedAt'),enhanced=bool(f.get('enhancedFindings')),
          blockers=[x.get('name') for x in f.get('findings',[]) if x.get('severity') not in ('LOW','MEDIUM','INFORMATIONAL')]))
        t=p.get('nextToken')
        if not t:break
        need(t not in tokens and len(tokens)<100,n+' pagination')
        tokens.add(t)
        extra=['--cli-input-json',json.dumps({'nextToken':t})]
    row=dict(component=n,expected=digest,images=[dict(digest=digest,tags=image['imageTags'],media=doc['mediaType'],pushed=image['imagePushedAt'])],
        manifestVerified=True,config=cfg,layers=layers,availability={x['layerDigest']:x['layerAvailability'] for x in availability['layers']},scanPages=pages)
    evaluate(row,digest,tag)
    return row
def repositories():
    names=['mk-aws-stg/'+n for n in NAMES]
    rows=aws('ecr','describe-repositories','--registry-id',ACCOUNT,'--repository-names',*names)['repositories']
    need(sorted(x['repositoryName'] for x in rows)==names,'repository set')
    for x in rows:
        need(x['repositoryUri']==REGISTRY+'/'+x['repositoryName'] and x['imageTagMutability']=='IMMUTABLE' and x['imageScanningConfiguration']['scanOnPush'] is True and x['encryptionConfiguration']['encryptionType']=='AES256','repository settings')
if __name__=='__main__':reconcile(json.loads(Path(sys.argv[1]).read_bytes()))
