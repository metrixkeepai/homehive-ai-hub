import unittest,hashlib,json,subprocess,sys
import preview as p
class Preview(unittest.TestCase):
    def test_render(self):
        body=subprocess.check_output([sys.executable,'bootstrap.py'])
        self.assertEqual(body,p.TEMPLATE.read_bytes())
        self.assertEqual(hashlib.sha256(body).hexdigest(),p.SHA)
        resources=json.loads(body)['Resources']
        self.assertEqual(len(resources),14)
        for name in ['PublishRole','ReleaseRole','MigrateRole']:
            self.assertEqual(resources[name]['Properties']['Policies'][-1]['PolicyDocument']['Statement'],[dict(Action='*',Effect='Deny',Resource='*')])
        for stmt in resources['PlanBoundary']['Properties']['PolicyDocument']['Statement']:
            self.assertTrue(all(a.split(':')[1].startswith(('List','Describe','Get')) for a in stmt['Action']))
    def test_identity(self):
        arn='arn:aws:sts::093466102726:assumed-role/AWSReservedSSO_MatrixKeepStagingOperator_1234567890abcdef/test'
        self.assertTrue(p.role(dict(Account=p.ACCOUNT,Arn=arn)).endswith('1234567890abcdef'))
        for bad in [arn.replace('Operator','Discovery'),arn+'/wrong',arn.replace(p.ACCOUNT,'000000000000')]:
            with self.assertRaises(ValueError):p.role(dict(Account=p.ACCOUNT,Arn=bad))
        with self.assertRaises(ValueError):p.role(dict(Account='000000000000',Arn=arn))
    def test_change_set(self):
        expected=json.loads(p.TEMPLATE.read_bytes())['Resources']
        cs=dict(StackId=f'arn:aws:cloudformation:{p.REGION}:{p.ACCOUNT}:stack/{p.STACK}/id',
            Status='CREATE_COMPLETE',ExecutionStatus='AVAILABLE',
            Parameters=[dict(ParameterKey='OperatorArn',ParameterValue='operator'),dict(ParameterKey='AlertEmail',ParameterValue='aws-matrixkeep-staging@scalivora.com')],
            Changes=[dict(ResourceChange=dict(Action='Add',LogicalResourceId=k,ResourceType=v['Type'])) for k,v in expected.items()])
        self.assertEqual(len(p.verify(cs,expected,'operator')),14)
        for bad in [dict(cs,Changes=[]),dict(cs,RoleARN='other'),dict(cs,ExecutionStatus='EXECUTE_COMPLETE'),dict(cs,Parameters=[])]:
            with self.assertRaises(ValueError):p.verify(bad,expected,'operator')
        cs['Changes'][0]['ResourceChange']['Action']='Modify'
        with self.assertRaises(ValueError):p.verify(cs,expected,'operator')
