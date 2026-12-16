import unittest,json,copy,tempfile
from pathlib import Path
from registry_window import *
from registry_changes import change_authority,operator,validate
from registry_execute import state_receipt
START='2026-12-16T14:00:00Z'
class Window(unittest.TestCase):
    def test_control(self):
        doc=template(START)
        base=original()
        self.assertEqual({k for k in doc['Resources'] if doc['Resources'][k]!=base['Resources'][k]}, {'PlanBoundary','DeployRole'})
        p=policy(START)
        self.assertEqual(doc['Resources']['PlanBoundary']['Properties']['PolicyDocument'],p)
        self.assertEqual(doc['Resources']['DeployRole']['Properties']['Policies'][0]['PolicyDocument'],p)
        self.assertEqual(len(ARNS),10)
        for stmt in p['Statement']:
            for a in stmt['Action']:
                if a.startswith(('s3:Get','s3:List','ecr:List','ecr:Describe')):continue
                self.assertIn(a,['ecr:CreateRepository','ecr:TagResource','s3:PutObject','s3:DeleteObject'])
                self.assertEqual(stmt['Condition']['DateLessThan']['aws:CurrentTime'],'2026-12-16T15:00:00Z')
                if a.startswith('ecr:'):self.assertEqual(stmt['Resource'],ARNS)
                if a=='s3:DeleteObject':self.assertEqual(stmt['Resource'],bucket+'/'+LOCK)
    def test_changes(self):
        for restore in [True,False]:
            target=original() if restore else template(START)
            name=('close-' if restore else 'open-')+'registry-'+DIGEST[:12]+'-20261216140000'
            cs=dict(StackId='stack',Status='CREATE_COMPLETE',ExecutionStatus='AVAILABLE',ChangeSetName=name,
                ChangeSetId=f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:changeSet/{name}/'+'a'*36,
                Parameters=[dict(ParameterKey='OperatorArn',ParameterValue=operator),dict(ParameterKey='AlertEmail',ParameterValue='aws-matrixkeep-staging@scalivora.com')],
                Changes=[dict(Type='Resource',ResourceChange=dict(LogicalResourceId=k,ResourceType=target['Resources'][k]['Type'],
                Action='Modify',Replacement='False',Scope=['Properties'],Details=[dict(Target=dict(Name=v,Attribute='Properties',RequiresRecreation='Never'))]))
                for k,v in [('PlanBoundary','PolicyDocument'),('DeployRole','Policies')]])
            self.assertEqual(validate(cs,target,'stack',START,restore),cs['ChangeSetId'])
            for bad in [dict(cs,NextToken='x'),dict(cs,RoleARN='x'),dict(cs,Changes=cs['Changes']*2),dict(cs,Parameters=[])]:
                with self.assertRaises(ValueError):validate(bad,target,'stack',START,restore)
            cs['Changes'][1]['ResourceChange']['Replacement']='True'
            with self.assertRaises(ValueError):validate(cs,target,'stack',START,restore)
    def test_review(self):
        with self.assertRaises(ValueError):report_bytes(b'{}')
        with self.assertRaises(ValueError):state_receipt(dict(version=4,resources=[]))
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp)
            import unittest.mock as mock
            with mock.patch('registry_window.report_bytes'),mock.patch('registry_window.DIGEST',hashof(b'test')):
                (home/f'mk-locked-registry-review-{SOURCE}.json').write_bytes(b'example')
                d=home/'.mk-private-registry-case'
                d.mkdir(mode=0o700)
                f=d/'registry.tfplan'
                f.write_bytes(b'changed')
                f.chmod(0o600)
                with self.assertRaises(ValueError):private_plan(home)
                f.write_bytes(b'test')
                self.assertEqual(private_plan(home),b'test')
                f.chmod(0o644)
                with self.assertRaises(ValueError):private_plan(home)
    def test_executor(self):
        p=change_authority('stack','id','time')
        self.assertEqual(p['Statement'][1]['Condition']['StringEquals']['cloudformation:ChangeSetName'],'id')
        for stmt in p['Statement'][2:]:
            self.assertEqual(stmt['Condition']['StringEquals']['aws:CalledViaFirst'],'cloudformation.amazonaws.com')
            self.assertNotIn('iam:PassRole',stmt['Action'])
