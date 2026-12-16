"""Validate ECR basic-scan responses against the exact immutable release set. No AWS writes."""
import json,re,sys
from pathlib import Path
from identity import ACCOUNT,REGION,verify
from registry_window import NAMES,unique,require

def check(report):
    verify(report['identity'],'publish',report['region'])
    tag=report['revision']
    require(re.fullmatch('[0-9a-f]{40}',tag),'Unpinned revision')
    require(sorted(report['repositories'])==NAMES,'Expected ten repositories')
    result={}
    for name,row in report['repositories'].items():
        image,=row['image']['imageDetails']
        scan=row['scan']
        for data in (image,scan):
            require(data['registryId']==ACCOUNT and data['repositoryName']==name,'Wrong repository')
        digest=image['imageDigest']
        require(tag in image['imageTags'] and re.fullmatch('sha256:[0-9a-f]{64}',digest)
            and digest==row['pushedDigest']==scan['imageId']['imageDigest'],'Image binding')
        require(scan['imageScanStatus']['status']=='COMPLETE','Basic scan incomplete')
        data=scan['imageScanFindings']
        require(data.get('imageScanCompletedAt') and data.get('vulnerabilitySourceUpdatedAt'),'Missing scan dates')
        counts=data['findingSeverityCounts']
        require(isinstance(counts,dict) and all(type(v)==int and v>=0 for v in counts.values()),'Invalid counts')
        require(not any(counts.get(k,0) for k in ('HIGH','CRITICAL')),'Blocking image findings')
        result[name.split('/')[1]]=digest
    return {'digests':result}

if __name__=='__main__':
    print(json.dumps(check(json.loads(Path(sys.argv[1]).read_text(),object_pairs_hook=unique)),indent=2))
