"""Mac, read-only. No publisher or management credentials, no mutations or downloads of layers."""
import concurrent.futures, hashlib, json, os, re, subprocess, tempfile
from pathlib import Path
A='093466102726'
R='eu-west-2'
OP='arn:aws:sts::093466102726:assumed-role/AWSReservedSSO_MatrixKeepStagingOperator_bf76fb0451b66513/matrixkeep-operator'
PIN='a601deb4f77c84bd7e88925f2504664d0f37b4685b05ff5f647b42d86a89c8ed'
def sha(b):return hashlib.sha256(b).hexdigest()
def run(*args):
    p=subprocess.run(args,capture_output=True,timeout=70)
    if p.returncode:
        code=re.search(rb'\(([A-Za-z]+(?:Exception|Denied|Error))\)',p.stderr)
        raise ValueError(code[1].decode() if code else 'CLI_error')
    return json.loads(p.stdout)
def aws(service,op,*args):
    return run('aws','--profile','mk-preview','--region',R,'--output','json','--no-cli-pager',service,op,*args)
def inspect(n):
    repo='mk-aws-stg/'+n
    expected=m['images'][n]['manifest']
    args=['--registry-id',A,'--repository-name',repo]
    result={'component':n,'expected':expected}
    def get(field,op,*rest):
        try:return aws('ecr',op,*args,*rest)
        except Exception as e:
            result[field+'Error']=str(e) if type(e)==ValueError else type(e).__name__
            return {}
    rows=get('list','describe-images').get('imageDetails')
    if rows is not None:
        result['images']=[dict(digest=r['imageDigest'],tags=r.get('imageTags',[]),pushed=r.get('imagePushedAt'),media=r.get('imageManifestMediaType')) for r in rows]
        result['exact']=[r['imageDigest'] for r in rows if m['revision'] in r.get('imageTags',[])]==[expected] and any(r['imageDigest']==expected and r.get('imageTags')==[m['revision']] for r in rows)
    if rows is None or any(r['imageDigest']==expected for r in rows):
        page=get('scan','describe-image-scan-findings','--image-id','imageDigest='+expected,'--no-paginate')
        if page:
            f=page.get('imageScanFindings',{})
            result.update(bound=page.get('registryId')==A and page.get('repositoryName')==repo and page.get('imageId',{}).get('imageDigest')==expected,
                status=page.get('imageScanStatus',{}).get('status'),counts=f.get('findingSeverityCounts'),completed=f.get('imageScanCompletedAt'),
                updated=f.get('vulnerabilitySourceUpdatedAt'),more=bool(page.get('nextToken')),enhanced=bool(f.get('enhancedFindings')),
                blocking=sorted({x.get('name','?') for x in f.get('findings',[]) if x.get('severity') in ['HIGH','CRITICAL']}))
        images=get('manifest','batch-get-image','--image-ids','imageDigest='+expected).get('images',[])
        if len(images)==1 and 'sha256:'+sha(images[0]['imageManifest'].encode())==expected:
            doc=json.loads(images[0]['imageManifest'])
            layers=sorted({x['digest'] for x in doc['layers']})
            result.update(manifest=True,layers=layers,config=doc['config']['digest'])
            if 0<len(layers)<=100:
                check=get('layers','batch-check-layer-availability','--layer-digests',*layers)
                result['available']=sorted(x['layerDigest'] for x in check.get('layers',[]) if x['layerAvailability']=='AVAILABLE') if check else None
        else:result['manifest']=None
    return result
if __name__=='__main__':
    os.umask(0o077)
    for k in list(os.environ):
        if k.startswith('AWS_') or k in ('GH_TOKEN','GITHUB_TOKEN','GH_DEBUG'):del os.environ[k]
    os.environ.update(AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true',GH_HOST='github.com',GH_PROMPT_DISABLED='1')
    raw=(Path(__file__).resolve().parents[1]/'security/retained-50335977929.json').read_bytes()
    if sha(raw)!=PIN:raise SystemExit('Candidate mismatch')
    m=json.loads(raw)
    for kind in ('secrets','variables'):
        try:print('Environment',kind,run('gh','api','repos/metrixkeepai/homehive-ai-hub/environments/matrixkeep-aws-staging/'+kind)['total_count'])
        except Exception:print(kind,'unverified')
    if aws('sts','get-caller-identity')['Arn']!=OP:raise SystemExit('Wrong staging operator')
    with concurrent.futures.ThreadPoolExecutor(3) as pool:rows=list(pool.map(inspect,sorted(m['images'])))
    dest=Path(tempfile.mkdtemp(dir=Path.home(),prefix='mk-readback-'))/'inventory.json'
    dest.write_text(json.dumps(rows,sort_keys=True,indent=2))
    for x in rows:
        info=x.get('images',[])
        print(x['component'],len(info) if 'images' in x else '?',x.get('exact'),x.get('status'),x.get('counts'),x.get('completed'),x.get('updated'),x.get('manifest'),len(x.get('layers',[])) if x.get('available')==x.get('layers') and 'layers' in x else '?',{k:v for k,v in x.items() if k.endswith('Error')})
    print('Read-only inventory',dest)
