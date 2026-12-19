"""Single-attempt ECR publisher. Caller supplies verified, time-bounded identity and disables SDK retries."""
import time
from datetime import datetime, timezone
from pathlib import Path

from oci_export import EvidenceError, NAMES, OCI, hashbytes, parse, raw, require, verify

ACCOUNT = '093466102726'
REGION = 'eu-west-2'
PIN = 'sha256:a601deb4f77c84bd7e88925f2504664d0f37b4685b05ff5f647b42d86a89c8ed'
RECORD = Path(__file__).resolve().parents[1]/'security'/'retained-50335977929.json'
PREFIX = 'mk-aws-stg/'


def budget(deadline):
    require(0 < deadline - time.time() <= 1800, 'WINDOW')


def repositories(ecr):
    names = [PREFIX+n for n in NAMES]
    response = ecr.describe_repositories(registryId=ACCOUNT, repositoryNames=names)
    rows = response['repositories']
    require(not response.get('nextToken') and sorted(r['repositoryName'] for r in rows)==names, 'REGISTRY_SET')
    for r in rows:
        require(r['registryId']==ACCOUNT and
                r['repositoryArn']==f"arn:aws:ecr:{REGION}:{ACCOUNT}:repository/"+r['repositoryName']
                and r['imageTagMutability']=='IMMUTABLE'
                and r['imageScanningConfiguration']['scanOnPush'] is True
                and r['encryptionConfiguration']['encryptionType']=='AES256', 'REGISTRY_POLICY')


def prepare(root, m):
    data = RECORD.read_bytes()
    require(hashbytes(data)==PIN and m==parse(data) and root.name=='mk-evidence-oci', 'RECORD_BINDING')
    audited = verify(root.with_name('mk-evidence'), m['revision'])['images']
    require(sorted(audited)==sorted(m['images'])==NAMES, 'AUDIT_SET')
    result = {}
    for n in NAMES:
        row = m['images'][n]
        require(audited[n]=={k:row[k] for k in ('manifest','config','scan','sbom')}, 'AUDIT_ROW')
        manifest = (root/n/'manifest.json').read_bytes()
        require(hashbytes(manifest)==row['manifest'], 'MANIFEST_DIGEST')
        doc = parse(manifest)
        result[PREFIX+n] = (manifest.decode(), row['manifest'],
                          {d['digest']:root/n/'blobs'/'sha256'/d['digest'][7:]
                           for d in [*doc['layers'],doc['config']]})
    return result


def upload(ecr, target, path, digest, deadline):
    budget(deadline)
    result = ecr.batch_check_layer_availability(**target, layerDigests=[digest])
    layer, = result['layers']
    require(not result.get('failures') and layer['layerDigest']==digest, 'LAYER_ID')
    if layer['layerAvailability']=='AVAILABLE':
        return
    require(layer['layerAvailability']=='UNAVAILABLE', 'LAYER_STATE')
    budget(deadline)
    init = ecr.initiate_layer_upload(**target)
    size = init['partSize']
    require(5*1024**2 <= size <= 20*1024**2, 'PART_SIZE')
    args = dict(target, uploadId=init['uploadId'])
    with path.open('rb') as stream:
        offset = 0
        while part := stream.read(size):
            budget(deadline)
            last = offset+len(part)-1
            reply = ecr.upload_layer_part(**args, partFirstByte=offset, partLastByte=last,
                                          layerPartBlob=part)
            require(reply['lastByteReceived']==last and reply['uploadId']==args['uploadId'], 'PART_ACK')
            offset = last+1
    budget(deadline)
    require(ecr.complete_layer_upload(**args, layerDigests=[digest])['layerDigest']==digest, 'LAYER_COMPLETE')


def stamp(value):
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace('Z','+00:00'))
    require(value.tzinfo is not None, 'TIMEZONE')
    return value.astimezone(timezone.utc)


def scan(ecr, target, digest, pushed, folder, deadline):
    args = dict(target,imageId={'imageDigest':digest},maxResults=1000)
    pages, seen = [], set()
    while True:
        budget(deadline)
        try:
            page = ecr.describe_image_scan_findings(**args)
        except ecr.exceptions.ScanNotFoundException:
            require(not pages, 'SCAN_DISAPPEARED')
            return None
        require(all(page[k]==v for k,v in target.items()) and page['imageId']['imageDigest']==digest, 'SCAN_BINDING')
        state = page['imageScanStatus']['status']
        if state in ('IN_PROGRESS','PENDING'):
            require(not pages, 'SCAN_REGRESSED')
            return None
        pages.append(page)
        if state!='COMPLETE' or not page.get('nextToken'):
            break
        token = page['nextToken']
        require(token not in seen and len(seen)<100, 'SCAN_PAGINATION')
        seen.add(token)
        args['nextToken'] = token
    name = target['repositoryName'].split('/')[1]
    payload = raw(pages)
    with (folder/(name+'.json')).open('xb') as f:
        f.write(payload)
    if state!='COMPLETE':
        known={'FAILED','UNSUPPORTED_IMAGE','ACTIVE','FINDINGS_UNAVAILABLE','LIMIT_EXCEEDED','SCAN_ELIGIBILITY_EXPIRED','IMAGE_ARCHIVED'}
        raise EvidenceError('SCAN_'+state if state in known else 'SCAN_STATUS')
    findings = pages[0]['imageScanFindings']
    completed = stamp(findings['imageScanCompletedAt'])
    source = stamp(findings['vulnerabilitySourceUpdatedAt'])
    require(pushed.timestamp()-1 <= completed.timestamp(), 'SCAN_PREDATES_PUSH')
    require(completed.timestamp() <= time.time()+60, 'SCAN_FUTURE')
    require(source<=completed, 'SCAN_SOURCE_AFTER_COMPLETION')
    counts = findings.get('findingSeverityCounts')
    require(isinstance(counts,dict) and all(type(v) is int and v>=0 for v in counts.values()), 'SCAN_COUNTS')
    allowed={'INFORMATIONAL','LOW','MEDIUM','HIGH','CRITICAL'}
    require(set(counts)<=allowed,'SCAN_UNKNOWN_COUNT')
    require(not any(counts.get(k,0) for k in ('HIGH','CRITICAL')), 'SCAN_BLOCKING_COUNT')
    for page in pages:
        data = page['imageScanFindings']
        page_counts=data.get('findingSeverityCounts',{})
        require(isinstance(page_counts,dict) and set(page_counts)<=allowed and
                all(type(v) is int and v>=0 for v in page_counts.values()),'SCAN_PAGE_COUNTS')
        require(not any(page_counts.get(k,0) for k in ('HIGH','CRITICAL')), 'SCAN_PAGE_BLOCKING_COUNT')
        require(all(f.get('severity') in allowed for f in data.get('findings',[])),'SCAN_UNKNOWN_DETAIL')
        require(not data.get('enhancedFindings'), 'SCAN_ENHANCED')
        require(all(f['severity'] not in ('HIGH','CRITICAL') for f in data.get('findings',[])), 'SCAN_BLOCKING_DETAIL')
    return dict(target, imageId=args['imageId'], imageScanStatus={'status':state},
                rawSHA256=hashbytes(payload), imageScanFindings=dict(findingSeverityCounts=counts,
                imageScanCompletedAt=completed.isoformat(),vulnerabilitySourceUpdatedAt=source.isoformat()))


def existing(ecr,target,tag,digest,blobs,deadline):
    rows=[]
    for selector in [{'imageTag':tag},{'imageDigest':digest}]:
        budget(deadline)
        try:
            page=ecr.describe_images(**target,imageIds=[selector])
        except ecr.exceptions.ImageNotFoundException:
            continue
        require(not page.get('nextToken') and len(page.get('imageDetails',[]))==1,'LOOKUP_SHAPE')
        row=page['imageDetails'][0]
        require(all(row.get(k)==v for k,v in target.items()),'LOOKUP_TARGET')
        require(row.get('imageDigest')==digest,'TAG_CONFLICT')
        require(row.get('imageTags')==[tag],'TAG_SET')
        require(row.get('imageManifestMediaType')==OCI+'manifest.v1+json','IMAGE_TYPE')
        rows.append(stamp(row['imagePushedAt']))
    if not rows:
        return None
    require(len(rows)==2 and rows[0]==rows[1],'INCONSISTENT_SELECTORS')
    require(0<rows[0].timestamp()<=time.time()+60,'REUSE_TIME')
    # prepare() has rehashed the complete offline manifest, layer blobs and config.
    for key in blobs:
        budget(deadline)
        check=ecr.batch_check_layer_availability(**target,layerDigests=[key])
        require(not check.get('failures') and len(check.get('layers',[]))==1,'REUSE_LAYER_RESPONSE')
        layer=check['layers'][0]
        require(layer.get('layerDigest')==key and layer.get('layerAvailability')=='AVAILABLE','REUSE_LAYER_MISSING')
    detail=dict(target,imageDigest=digest,imageTags=[tag],imagePushedAt=rows[0].isoformat(),
                imageManifestMediaType=OCI+'manifest.v1+json')
    return dict(pushedDigest=digest,image={'imageDetails':[detail]},reused=True)


def scans(ecr,targets,result,folder,deadline):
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


def publish(ecr, root, m, deadline):
    budget(deadline)
    release = prepare(root,m)
    tag = m['revision']
    folder = root.parent/'ecr-raw'
    folder.mkdir(mode=0o700)
    repositories(ecr)
    targets = {n:dict(registryId=ACCOUNT,repositoryName=n) for n in release}
    result = {}
    for n,target in targets.items():
        _,digest,blobs=release[n]
        prior=existing(ecr,target,tag,digest,blobs,deadline)
        if prior:
            result[n]=prior
    # Refuse any unsafe retained image before issuing even a single write.
    scans(ecr,targets,result,folder,deadline)
    reused=set(result)
    for n,(manifest,digest,blobs) in release.items():
        if n in reused:
            continue
        target = targets[n]
        for key,path in blobs.items():
            upload(ecr,target,path,key,deadline)
        budget(deadline)
        started = time.time()
        image = ecr.put_image(**target,imageTag=tag,imageDigest=digest,imageManifest=manifest,
                              imageManifestMediaType=OCI+'manifest.v1+json')['image']
        require(image['imageId']['imageDigest']==digest and image['imageId']['imageTag']==tag, 'PUT_BINDING')
        row, = ecr.describe_images(**target,imageIds=[{'imageDigest':digest}])['imageDetails']
        require(all(row[k]==v for k,v in target.items()) and row['imageDigest']==digest and
                row['imageTags']==[tag] and row['imageManifestMediaType']==OCI+'manifest.v1+json', 'IMAGE_BINDING')
        pushed = stamp(row['imagePushedAt'])
        require(started-60 <= pushed.timestamp() <= time.time()+60, 'PUSH_TIME')
        detail = dict(target,imageDigest=digest,imageTags=[tag],imagePushedAt=pushed.isoformat(),
                      imageManifestMediaType=row['imageManifestMediaType'])
        result[n] = dict(pushedDigest=digest,image={'imageDetails':[detail]})
    scans(ecr,targets,{n:r for n,r in result.items() if n not in reused},folder,deadline)
    for n in reused:
        _,digest,blobs=release[n]
        prior=existing(ecr,targets[n],tag,digest,blobs,deadline)
        require(prior and prior['image']==result[n]['image'],'REUSE_DRIFT')
    repositories(ecr)
    budget(deadline)
    return result
