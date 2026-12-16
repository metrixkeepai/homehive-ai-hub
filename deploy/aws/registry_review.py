"""Print only the reviewed, create-only ECR subset of a saved Terraform plan."""
import hashlib,json,subprocess,sys
from pathlib import Path
from identity import REGION,ACCOUNT
expected={f'aws_ecr_repository.component["{k}"]':f'mk-aws-stg/{k}' for k in
          'gateway web auth rest files storage mail connector migrate tick'.split()}
def review(plan):
    if (plan.get('errored') or plan.get('deferred_changes') or plan.get('resource_drift')
        or plan.get('applyable') is not True or plan.get('terraform_version')!='1.12.2'):
        raise ValueError('Plan failed, deferred changes, drift or Terraform version mismatch')
    seen={}
    for item in plan['resource_changes']:
        change=item['change']
        if item['mode']=='data' and change['actions'] in (['read'],['no-op']):continue
        addr=item['address']
        if (addr not in expected or addr in seen or item['mode']!='managed' or change['actions']!=['create']
            or change.get('before') is not None or change.get('importing') or item.get('previous_address')
            or item['provider_name']!='registry.terraform.io/hashicorp/aws'):
            raise ValueError('Unapproved action or resource')
        v=change['after']
        if (v['name']!=expected[addr] or v['image_tag_mutability']!='IMMUTABLE' or v.get('force_delete')
            or v.get('region')!=REGION or v['image_scanning_configuration']!=[{'scan_on_push':True}]
            or v['tags_all']!={'Project':'MatrixKeep','ManagedBy':'Terraform','Environment':'aws-staging','CostCentre':'MK-AWS-STG'}):
            raise ValueError('Repository settings drift')
        seen[addr]=v['name']
    if seen!=expected:raise ValueError('Incomplete registry plan')
    return sorted(seen.values())
if __name__=='__main__':
    path=Path(sys.argv[1]).resolve()
    digest=hashlib.sha256(path.read_bytes()).hexdigest()
    plan=json.loads(subprocess.check_output(['terraform','show','-json',str(path)]))
    if digest!=hashlib.sha256(path.read_bytes()).hexdigest():raise ValueError('Plan changed')
    print(json.dumps(dict(targetAccount=ACCOUNT,region=REGION,sha256=digest,create=review(plan)),indent=2))
