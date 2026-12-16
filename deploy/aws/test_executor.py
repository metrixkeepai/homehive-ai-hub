import json,unittest
import execute_reviewed as e
import executor_policy as p
from pathlib import Path
class Executor(unittest.TestCase):
    def test_policy(self):
        self.assertEqual(json.loads(Path('executor-policy.json').read_bytes()),p.policy())
        for s in p.policy()['Statement']:
            if 'cloudformation:ExecuteChangeSet' in s['Action']:
                self.assertEqual(s['Resource'],p.stack)
                self.assertEqual(s['Condition']['StringEquals']['cloudformation:ChangeSetName'],[p.name,p.cs])
            if not s['Action'][0].startswith('cloudformation:'):
                self.assertEqual(s['Condition']['StringEquals']['aws:CalledViaFirst'],'cloudformation.amazonaws.com')
            self.assertFalse(set(s['Action']) & {'iam:PassRole','iam:CreateAccessKey','cloudformation:CreateChangeSet','cloudformation:UpdateStack','sts:AssumeRole'})
    def test_exact(self):
        who=dict(Account=e.ACCOUNT,Arn=f'arn:aws:sts::{e.ACCOUNT}:assumed-role/AWSReservedSSO_MatrixKeepBootstrapExecutor_1234567890abcdef/owner')
        body=json.loads(e.TEMPLATE.read_bytes())
        status=dict(StackId=p.stack[:-1]+'test',StackStatus='REVIEW_IN_PROGRESS')
        cs=dict(ChangeSetId=e.cs,ChangeSetName=p.name,Status='CREATE_COMPLETE',ExecutionStatus='AVAILABLE',
            Capabilities=['CAPABILITY_NAMED_IAM'],StackName=e.STACK,StackId=status['StackId'],
            Parameters=[dict(ParameterKey='OperatorArn',ParameterValue=p.operator),dict(ParameterKey='AlertEmail',ParameterValue='aws-matrixkeep-staging@scalivora.com')],
            Changes=[dict(ResourceChange=dict(Action='Add',LogicalResourceId=k,ResourceType=v['Type'])) for k,v in body['Resources'].items()])
        self.assertEqual(len(e.validate(who,cs,body,status)),14)
        for bad in [dict(ChangeSetId=e.cs+'1'),dict(ExecutionStatus='OBSOLETE'),dict(RoleARN='other'),dict(Parameters=[]),dict(Changes=[]),dict(NotificationARNs=['other']),dict(StackId=p.stack[:-1]+'other')]:
            with self.assertRaises((ValueError,SystemExit)):e.validate(who,{**cs,**bad},body,status)
        for bad in [dict(who,Account='000000000000'),dict(who,Arn=who['Arn'].replace('BootstrapExecutor','StagingOperator'))]:
            with self.assertRaises(SystemExit):e.validate(bad,cs,body,status)
        with self.assertRaises(SystemExit):e.validate(who,cs,dict(body,Resources={}),status)
        with self.assertRaises(SystemExit):e.validate(who,cs,body,dict(status,StackStatus='CREATE_COMPLETE'))
    def test_registry_guard(self):
        import registry_review as r
        def item(k,v):
            return dict(address=k,mode='managed',provider_name='registry.terraform.io/hashicorp/aws',
                change=dict(actions=['create'],after=dict(name=v,region=e.REGION,image_tag_mutability='IMMUTABLE',
                image_scanning_configuration=[dict(scan_on_push=True)],tags_all=dict(Project='MatrixKeep',ManagedBy='Terraform',Environment='aws-staging',CostCentre='MK-AWS-STG'))))
        rows=[item(k,v) for k,v in r.expected.items()]
        plan=dict(applyable=True,terraform_version='1.12.2',resource_changes=rows)
        self.assertEqual(len(r.review(plan)),10)
        for changes in [rows[:-1],rows+rows[:1]]:
            with self.assertRaises(ValueError):r.review(dict(plan,resource_changes=changes))
        for actions in [['update'],['delete','create'],['delete']]:
            rows[0]['change']['actions']=actions
            with self.assertRaises(ValueError):r.review(plan)
        rows[0]['change']['actions']=['create']
        rows[0]['change']['after']['region']='us-east-1'
        with self.assertRaises(ValueError):r.review(plan)
