import unittest,json
from decimal import Decimal as D
from pilot_checks import validate_status,TEMPLATE
from pilot_cost import estimate,LIMIT
class Pilot(unittest.TestCase):
    def test_status(self):
        resources={k:'CREATE_COMPLETE' for k in json.loads(TEMPLATE.read_bytes())['Resources']}
        doc=dict(stack='CREATE_COMPLETE',resources=resources)
        encode=lambda d:json.dumps(d).encode()
        self.assertEqual(validate_status(encode(doc))['count'],14)
        for bad in [dict(doc,stack='ROLLBACK_COMPLETE'),dict(doc,resources={}),
            dict(doc,resources=dict(resources,StateBucket='CREATE_IN_PROGRESS')),
            dict(doc,resources=dict(resources,Extra='CREATE_COMPLETE'))]:
            with self.assertRaises(ValueError):validate_status(encode(bad))
        with self.assertRaises(ValueError):validate_status(b'{"stack":"x",'+encode(doc)[1:])
    def test_cost(self):
        jobs=['tick','review','retention','mail','connector']
        n,usd=estimate(31,310,jobs)
        self.assertEqual(n,20865)
        self.assertEqual(round(usd,2),D('74.57'))
        self.assertTrue(estimate(31,310,jobs,180)[1]>usd>LIMIT>estimate(31,320,[])[1])
        self.assertEqual(estimate(31,310,jobs,1)[1],usd)
        self.assertEqual(estimate(28,0,['review'])[0],2)
        with self.assertRaises(ValueError):estimate(30,0,['tick','tick'])

    def test_read_only_registry_sequence(self):
        from first_plan import preview,operator,ACCOUNT
        from registry_review import expected
        from pathlib import Path
        sha='a'*40
        status=json.dumps(dict(stack='CREATE_COMPLETE',resources={k:'CREATE_COMPLETE' for k in json.loads(TEMPLATE.read_bytes())['Resources']})).encode()
        calls=[]
        bad=set()
        def run(args,env,cwd):
            calls.append(args[:2])
            api=' '.join(args[:2])
            if api=='git rev-parse':return sha.encode()
            if api=='git status':return b''
            if api=='git ls-files':return b'foundation.tf\n'
            if api=='git show':return Path(__file__).with_name('foundation.tf').read_bytes()
            if api=='terraform version':return b'{"terraform_version":"1.12.2"}'
            if api=='aws sts' and args[2]=='get-caller-identity':
                role=operator.split('/')[-1] if '--profile' in args else 'mk-aws-stg-deploy'
                if 'identity' in bad:role='wrong'
                return json.dumps(dict(Account=ACCOUNT,Arn=f'arn:aws:sts::{ACCOUNT}:assumed-role/{role}/tester'))
            if api=='aws sts' and args[2]=='assume-role':
                return json.dumps(dict(Credentials=dict(AccessKeyId='fake',SecretAccessKey='fake',SessionToken='never-emit')))
            if api=='aws cloudformation':
                if args[2]=='describe-stacks':
                    return json.dumps(dict(Stacks=[dict(StackId='arn:aws:cloudformation:eu-west-2:093466102726:stack/mk-aws-stg-bootstrap/id',
                        StackStatus='CREATE_COMPLETE',Parameters=[dict(ParameterKey='OperatorArn',ParameterValue=operator),
                        dict(ParameterKey='AlertEmail',ParameterValue='aws-matrixkeep-staging@scalivora.com')])]))
                self.assertEqual(args[2],'get-template')
                return json.dumps(dict(TemplateBody={} if 'template' in bad else TEMPLATE.read_text()))
            if api=='aws ecr':
                self.assertEqual(args[2],'describe-repositories')
                return json.dumps(dict(verifiedAbsent='collision' not in bad))
            if api=='aws s3api':
                self.assertEqual(args[2],'list-objects-v2')
                return json.dumps(dict(KeyCount=int('state' in bad),IsTruncated=False))
            if api=='terraform init':return b''
            if api=='terraform plan':
                self.assertIn('-target=aws_ecr_repository.component',args)
                (Path(cwd)/'registry.tfplan').write_bytes(b'unit test')
                return b''
            if api=='terraform show':
                rows=[dict(address=k,mode='managed',provider_name='registry.terraform.io/hashicorp/aws',
                    change=dict(actions=['create'],after=dict(name=v,region='eu-west-2',image_tag_mutability='IMMUTABLE',
                    image_scanning_configuration=[dict(scan_on_push=True)],tags_all=dict(Project='MatrixKeep',ManagedBy='Terraform',Environment='aws-staging',CostCentre='MK-AWS-STG')))) for k,v in expected.items()]
                return json.dumps(dict(applyable=True,terraform_version='1.12.2',resource_changes=rows))
            self.fail(api)
        result=preview(status,sha,run)
        self.assertEqual(len(result['repositories']),10)
        self.assertNotIn('never-emit',json.dumps(result))
        for fail in ['identity','state','collision','template']:
            bad.clear()
            bad.add(fail)
            calls.clear()
            with self.assertRaises(ValueError):preview(status,sha,run)
            self.assertNotIn(['terraform','init'],calls)
