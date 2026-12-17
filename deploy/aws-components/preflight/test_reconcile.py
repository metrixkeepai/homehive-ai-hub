import json, unittest
import aws_readiness as r
from registry_window import NAMES

def snapshot():
    instances=[]
    for name in NAMES:
        attrs=dict(id=name,name=name,arn=f'arn:aws:ecr:{r.REGION}:{r.ACCOUNT}:repository/{name}',
                   image_tag_mutability='IMMUTABLE',image_scanning_configuration=[{'scan_on_push':True}],
                   encryption_configuration=[{'encryption_type':'AES256'}],force_delete=False)
        instances.append(dict(index_key=name.split('/')[1],attributes=attrs))
    return dict(version=4,serial=3,lineage='fixture',resources=[
        dict(mode='managed',type='aws_ecr_repository',name='component',instances=instances)])

class ReadOnly(unittest.TestCase):
    def test_state(self):
        self.assertEqual(r.validate_snapshot(json.dumps(snapshot()).encode())['serial'],3)
    def test_drift(self):
        for key,value in [('force_delete',True),('arn','foreign'),('image_tag_mutability','MUTABLE'),
                          ('image_scanning_configuration',[dict(scan_on_push=False)]),
                          ('encryption_configuration',[dict(encryption_type='other')])]:
            s=snapshot()
            s['resources'][0]['instances'][0]['attributes'][key]=value
            with self.assertRaises(ValueError):r.validate_snapshot(json.dumps(s).encode())
    def test_extra_or_missing(self):
        for change in ('missing','added'):
            s=snapshot()
            if change=='added':s['resources'].append(dict(mode='managed',type='aws_vpc'))
            else:s['resources'][0]['instances'].pop()
            with self.assertRaises(ValueError):r.validate_snapshot(json.dumps(s).encode())

    def test_read_only_flow(self):
        from unittest.mock import patch
        from pathlib import Path
        sha='a'*40
        def fake(args,env,base):
            if args[0]=='git':return sha.encode() if args[1]=='rev-parse' else b''
            self.assertEqual(args[0],'aws')
            op=args[2]
            self.assertIn(op,['get-caller-identity','assume-role','describe-stacks','get-template',
                              'list-change-sets','list-objects-v2','head-object','get-object',
                              'describe-availability-zones','describe-vpcs','describe-db-engine-versions'])
            if op=='get-object':
                Path(args[args.index('--if-match')+2]).write_text(json.dumps(snapshot()))
            session='AWSReservedSSO_MatrixKeepStagingOperator_bf76fb0451b66513/matrixkeep-operator' if '--profile' in args else 'mk-aws-stg-deploy/infra-read-'+sha[:12]
            return json.dumps({
                'get-caller-identity':dict(Account=r.ACCOUNT,Arn=f'arn:aws:sts::{r.ACCOUNT}:assumed-role/'+session),
                'assume-role':dict(Credentials=dict(AccessKeyId='fake',SecretAccessKey='fake',SessionToken='fake')),
                'describe-stacks':dict(Stacks=[dict(StackId='arn:aws:cloudformation:eu-west-2:093466102726:stack/mk-aws-stg-bootstrap/id',StackStatus='UPDATE_COMPLETE',LastUpdatedTime='time',Parameters=[dict(ParameterKey='OperatorArn',ParameterValue=r.operator),dict(ParameterKey='AlertEmail',ParameterValue='aws-matrixkeep-staging@scalivora.com')])]),
                'get-template':dict(TemplateBody=r.TEMPLATE.read_text()),
                'list-change-sets':dict(Summaries=[]),
                'list-objects-v2':dict(IsTruncated=False,KeyCount=1,Contents=[dict(Key=r.KEY)]),
                'head-object':dict(ServerSideEncryption='AES256',VersionId='x',ContentLength=100,ETag='etag'),
                'get-object':dict(VersionId='x',ETag='etag'),
                'describe-availability-zones':dict(AvailabilityZones=[dict(RegionName=r.REGION,ZoneId=n) for n in ('a','b')]),
                'describe-vpcs':dict(Vpcs=[]),
                'describe-db-engine-versions':['17.1']}[op]).encode()
        with patch.object(r,'command',fake),patch.object(r,'inspect',return_value={}):
            summary=r.reconcile(sha)
        self.assertNotIn('fake',json.dumps(summary))
        self.assertFalse(summary['terraformPlanGenerated'])
        self.assertEqual(summary['state']['serial'],3)

if __name__=='__main__':unittest.main()
