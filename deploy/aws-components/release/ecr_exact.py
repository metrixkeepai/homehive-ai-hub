"""Single-attempt ECR publisher. Caller supplies verified, time-bounded identity and disables SDK retries."""
import time
from datetime import datetime, timezone
from pathlib import Path

from oci_export import NAMES, OCI, hashbytes, parse, raw, require, verify

ACCOUNT = '093466102726'
REGION = 'eu-west-2'
PIN = 'sha256:a601deb4f77c84bd7e88925f2504664d0f37b4685b05ff5f647b42d86a89c8ed'
RECORD = Path(__file__).resolve().parents[1]/'security'/'retained-50335977929.json'
PREFIX = 'mk-aws-stg/'


def budget(deadline):
    require(0 < deadline - time.time() <= 1800)


def repositories(ecr):
    names = [PREFIX+n for n in NAMES]
    response = ecr.describe_repositories(registryId=ACCOUNT, repositoryNames=names)
    rows = response['repositories']
    require(not response.get('nextToken') and sorted(r['repositoryName'] for r in rows)==names)
    for r in rows:
        require(r['registryId']==ACCOUNT and
                r['repositoryArn']==f"arn:aws:ecr:{REGION}:{ACCOUNT}:repository/"+r['repositoryName']
                and r['imageTagMutability']=='IMMUTABLE'
                and r['imageScanningConfiguration']['scanOnPush'] is True
                and r['encryptionConfiguration']['encryptionType']=='AES256')


def prepare(root, m):
    data = RECORD.read_bytes()
    require(hashbytes(data)==PIN and m==parse(data) and root.name=='mk-evidence-oci')
    audited = verify(root.with_name('mk-evidence'), m['revision'])['images']
    require(sorted(audited)==sorted(m['images'])==NAMES)
    result = {}
    for n in NAMES:
        row = m['images'][n]
        require(audited[n]=={k:row[k] for k in ('manifest','config','scan','sbom')})
        manifest = (root/n/'manifest.json').read_bytes()
        require(hashbytes(manifest)==row['manifest'])
        doc = parse(manifest)
        result[PREFIX+n] = (manifest.decode(), row['manifest'],
                          {d['digest']:root/n/'blobs'/'sha256'/d['digest'][7:]
                           for d in [*doc['layers'],doc['config']]})
    return result


def upload(ecr, target, path, digest, deadline):
    budget(deadline)
    result = ecr.batch_check_layer_availability(**target, layerDigests=[digest])
    layer, = result['layers']
    require(not result.get('failures') and layer['layerDigest']==digest)
    if layer['layerAvailability']=='AVAILABLE':
        return
    require(layer['layerAvailability']=='UNAVAILABLE')
    budget(deadline)
    init = ecr.initiate_layer_upload(**target)
    size = init['partSize']
    require(5*1024**2 <= size <= 20*1024**2)
    args = dict(target, uploadId=init['uploadId'])
    with path.open('rb') as stream:
        offset = 0
        while part := stream.read(size):
            budget(deadline)
            last = offset+len(part)-1
            reply = ecr.upload_layer_part(**args, partFirstByte=offset, partLastByte=last,
                                          layerPartBlob=part)
            require(reply['lastByteReceived']==last and reply['uploadId']==args['uploadId'])
            offset = last+1
    budget(deadline)
    require(ecr.complete_layer_upload(**args, layerDigests=[digest])['layerDigest']==digest)


def stamp(value):
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace('Z','+00:00'))
    require(value.tzinfo is not None)
    return value.astimezone(timezone.utc)


def scan(ecr, target, digest, pushed, folder, deadline):
    args = dict(target,imageId={'imageDigest':digest},maxResults=1000)
    pages, seen = [], set()
    while True:
        budget(deadline)
        try:
            page = ecr.describe_image_scan_findings(**args)
        except ecr.exceptions.ScanNotFoundException:
            require(not pages)
            return None
        require(all(page[k]==v for k,v in target.items()) and page['imageId']['imageDigest']==digest)
        state = page['imageScanStatus']['status']
        if state in ('IN_PROGRESS','PENDING'):
            require(not pages)
            return None
        pages.append(page)
        if state!='COMPLETE' or not page.get('nextToken'):
            break
        token = page['nextToken']
        require(token not in seen and len(seen)<100)
        seen.add(token)
        args['nextToken'] = token
    name = target['repositoryName'].split('/')[1]
    payload = raw(pages)
    with (folder/(name+'.json')).open('xb') as f:
        f.write(payload)
    require(state=='COMPLETE')
    findings = pages[0]['imageScanFindings']
    completed = stamp(findings['imageScanCompletedAt'])
    source = stamp(findings['vulnerabilitySourceUpdatedAt'])
    require(pushed.timestamp()-1 <= completed.timestamp() <= time.time()+60 and source<=completed)
    counts = findings['findingSeverityCounts']
    require(isinstance(counts,dict) and all(type(v) is int and v>=0 for v in counts.values()))
    require(not any(counts.get(k,0) for k in ('HIGH','CRITICAL')))
    for page in pages:
        data = page['imageScanFindings']
        require(not data.get('enhancedFindings'))
        require(all(f['severity'] not in ('HIGH','CRITICAL') for f in data.get('findings',[])))
    return dict(target, imageId=args['imageId'], imageScanStatus={'status':state},
                rawSHA256=hashbytes(payload), imageScanFindings=dict(findingSeverityCounts=counts,
                imageScanCompletedAt=completed.isoformat(),vulnerabilitySourceUpdatedAt=source.isoformat()))


def publish(ecr, root, m, deadline):
    budget(deadline)
    release = prepare(root,m)
    tag = m['revision']
    folder = root.parent/'ecr-raw'
    folder.mkdir(mode=0o700)
    repositories(ecr)
    targets = {n:dict(registryId=ACCOUNT,repositoryName=n) for n in release}
    for n,target in targets.items():
        for selector in [{'imageTag':tag},{'imageDigest':release[n][1]}]:
            budget(deadline)
            try:
                ecr.describe_images(**target,imageIds=[selector])
            except ecr.exceptions.ImageNotFoundException:
                continue
            raise ValueError('Existing image or tag. Reconcile before publication.')
    result = {}
    for n,(manifest,digest,blobs) in release.items():
        target = targets[n]
        for key,path in blobs.items():
            upload(ecr,target,path,key,deadline)
        budget(deadline)
        started = time.time()
        image = ecr.put_image(**target,imageTag=tag,imageDigest=digest,imageManifest=manifest,
                              imageManifestMediaType=OCI+'manifest.v1+json')['image']
        require(image['imageId']['imageDigest']==digest and image['imageId']['imageTag']==tag)
        row, = ecr.describe_images(**target,imageIds=[{'imageDigest':digest}])['imageDetails']
        require(all(row[k]==v for k,v in target.items()) and row['imageDigest']==digest and
                row['imageTags']==[tag] and row['imageManifestMediaType']==OCI+'manifest.v1+json')
        pushed = stamp(row['imagePushedAt'])
        require(started-60 <= pushed.timestamp() <= time.time()+60)
        detail = dict(target,imageDigest=digest,imageTags=[tag],imagePushedAt=pushed.isoformat(),
                      imageManifestMediaType=row['imageManifestMediaType'])
        result[n] = dict(pushedDigest=digest,image={'imageDetails':[detail]})
    pending = list(result)
    while pending:
        for n in pending.copy():
            row = result[n]
            report = scan(ecr,targets[n],row['pushedDigest'],
                          stamp(row['image']['imageDetails'][0]['imagePushedAt']),folder,deadline)
            if report:
                row['scan'] = report
                pending.remove(n)
        if pending:
            time.sleep(5)
    repositories(ecr)
    budget(deadline)
    return result
