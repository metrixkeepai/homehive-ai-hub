from pathlib import Path
from registry_gate import *
import unittest
class Gate(unittest.TestCase):
    def test_rights(self):
        policy=json.loads(Path(__file__).with_name('registry-state.json').read_text())
        self.assertEqual(policy,state_policy())
        for s in policy['Statement']:
            for a in s['Action']:
                self.assertTrue(a.startswith('s3:'))
                if a=='s3:DeleteObject':self.assertEqual(s['Resource'],bucket+'/'+LOCK)
                if a=='s3:PutObject':
                    self.assertEqual(s['Resource'],[bucket+'/'+KEY,bucket+'/'+LOCK])
                    self.assertEqual(s['Condition']['StringEquals']['s3:x-amz-server-side-encryption'],'AES256')
        self.assertIn('-lock=true',plan_args())
        self.assertNotIn('-lock=false',plan_args())
    def test_backend(self):
        config=dict(bucket=BUCKET,key=KEY,allowed_account_ids=[ACCOUNT],region=REGION,encrypt=True,use_lockfile=True,profile='mk-state')
        def check(c):backend(dict(backend=dict(type='s3',config=c)))
        check(config)
        for k in config:
            with self.assertRaises(ValueError):check(dict(config,**{k:None}))
    def test_state(self):
        for keys in [[LOCK],[KEY,LOCK],['other']]:
            with self.assertRaises(ValueError):check_state(lambda *a:dict(IsTruncated=False,KeyCount=len(keys),Contents=[dict(Key=k) for k in keys]))
    def test_repositories(self):
        rows=[]
        for addr,name in expected.items():
            after=dict(name=name,region=REGION,force_delete=False,image_tag_mutability='IMMUTABLE',
                image_scanning_configuration=[dict(scan_on_push=True)],encryption_configuration=[dict(encryption_type='AES256')],
                tags_all=dict(Project='MatrixKeep',Environment='aws-staging',ManagedBy='Terraform',CostCentre='MK-AWS-STG'))
            rows.append(dict(mode='managed',address=addr,provider_name='registry.terraform.io/hashicorp/aws',change=dict(actions=['create'],after=after)))
        plan=dict(applyable=True,terraform_version='1.12.2',resource_changes=rows)
        self.assertEqual(len(locked_review(plan)),10)
        for k,v in [('force_delete',True),('encryption_configuration',[]),('image_tag_mutability','MUTABLE'),('image_scanning_configuration',[]),('region','us-east-1'),('image_tag_mutability_exclusion_filter',[{}])]:
            rows[-1]['change']['after']=dict(after,**{k:v})
            with self.assertRaises(ValueError):locked_review(plan)
        rows.pop()
        with self.assertRaises(ValueError):locked_review(plan)
