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
                    self.assertEqual(s['Resource'],bucket+'/'+LOCK)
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
        for keys in [[KEY],[LOCK],[KEY,LOCK],['other']]:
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
    def test_session_reuse(self):
        from locked_registry import state_config
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp)
            (home/'.aws').mkdir()
            config=home/'.aws/config'
            for profile in ['sso_session = test\n[sso-session test]\n','']:
                (home/'state-config').unlink(missing_ok=True)
                content='[profile mk-preview]\n'+profile+'sso_region = eu-west-2\nsso_start_url = https://example.invalid/start\ncredential_process = never\n'
                config.write_text(content)
                out=Path(state_config(home,home)).read_text()
                self.assertNotIn('never',out)
                self.assertIn('MatrixKeepRegistryState',out)
                self.assertEqual(config.read_text(),content)
    def test_bucket(self):
        from executor_policy import bucket
        data={'get-bucket-location':dict(LocationConstraint=REGION),
            'get-bucket-versioning':dict(Status='Enabled'),
            'get-bucket-policy-status':dict(PolicyStatus=dict(IsPublic=False)),
            'get-public-access-block':dict(PublicAccessBlockConfiguration=dict(BlockPublicAcls=True,IgnorePublicAcls=True,BlockPublicPolicy=True,RestrictPublicBuckets=True)),
            'get-bucket-ownership-controls':dict(OwnershipControls=dict(Rules=[dict(ObjectOwnership='BucketOwnerEnforced')])),
            'get-bucket-encryption':dict(ServerSideEncryptionConfiguration=dict(Rules=[dict(ApplyServerSideEncryptionByDefault=dict(SSEAlgorithm='AES256'))])),
            'get-bucket-policy':dict(Policy=json.dumps(json.loads(TEMPLATE.read_bytes())['Resources']['StateTransport']['Properties']['PolicyDocument']))}
        inspect_bucket(data.get)
        data['get-bucket-versioning']['Status']='Suspended'
        with self.assertRaises(ValueError):inspect_bucket(data.get)
    def test_receipt(self):
        from registry_receipt import inspect
        tags=dict(Project='MatrixKeep',ManagedBy='Terraform',Environment='aws-staging',CostCentre='MK-AWS-STG')
        def aws(_,action,*args):
            if action=='list-tags-for-resource':return dict(tags=[dict(Key=k,Value=v) for k,v in tags.items()])
            name=args[-1]
            return dict(repositories=[dict(repositoryName=name,repositoryArn=f'arn:aws:ecr:{REGION}:{ACCOUNT}:repository/{name}',
                registryId=ACCOUNT,repositoryUri=f'{ACCOUNT}.dkr.ecr.{REGION}.amazonaws.com/{name}',
                imageTagMutability='IMMUTABLE',encryptionConfiguration=dict(encryptionType='AES256'),
                imageScanningConfiguration=dict(scanOnPush=True))])
        self.assertEqual(len(inspect(aws)['repositories']),10)
        tags.clear()
        with self.assertRaises(ValueError):inspect(aws)
