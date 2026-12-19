import copy,json,unittest,time
from unittest.mock import patch
from datetime import datetime,timezone
import registry as r,roles,infra
class Delivery(unittest.TestCase):
    def test_pin(self):
        self.assertEqual(len(r.retained()['images']),10)
    def test_iam(self):
        t=roles.template()['Resources']
        self.assertEqual(len(t),10)
        for k,env in roles.ENV.items():
            p=t['Native'+k.title()]['Properties']
            cond=p['AssumeRolePolicyDocument']['Statement'][0]['Condition']['StringEquals']
            self.assertEqual(cond['token.actions.githubusercontent.com:actor_id'],'96831922')
            self.assertTrue(cond['token.actions.githubusercontent.com:sub'].endswith(':environment:'+env))
            self.assertEqual(cond['token.actions.githubusercontent.com:ref'],roles.REF)
        for name,item in t.items():
            rows=item['Properties']
            for policy in rows.get('Policies',[rows]):
                for row in policy['PolicyDocument']['Statement']:
                    self.assertNotIn('ecr:DeleteRepository',row['Action'])
                    self.assertNotIn('secretsmanager:GetSecretValue',row['Action'])
                    if 'iam:PassRole' in row['Action']:
                        self.assertIsInstance(row['Resource'],list)
                        self.assertIn('iam:PassedToService',row['Condition']['StringEquals'])
                    if 'ecr:PutImage' in row['Action']:
                        self.assertEqual(name,'NativePublish')
                        self.assertTrue(row['Resource'].endswith('/rest'))
                    if name=='NativePlan':
                        self.assertNotIn(roles.OBJ+roles.KEY,[row['Resource']] if 's3:PutObject' in row['Action'] else [])
    def test_budget(self):
        costs=json.loads((r.HERE.parent/'aws-components/planning/london-50489148315.json').read_text())['forecast90Seconds']['costs']
        costs.update(tax=0,ci=0,integration=0,overlap=0,recovery=0)
        req=dict(monthlyUSD=costs,workerSeconds=90,phase='prepare',tester='8.8.8.8/32',certificate='arn:aws:acm:eu-west-2:093466102726:certificate/'+'a'*36)
        fn=lambda:infra.variables(req,dict.fromkeys(r.NAMES,'test'))
        self.assertLessEqual(fn()['reviewed_monthly_usd']*1.1,150)
        req['workerSeconds']=95
        self.assertRaises(ValueError,fn)
        req['workerSeconds']=90
        costs['tax']=1
        self.assertRaises(ValueError,fn)
        del costs['tax']
        self.assertRaises(ValueError,fn)
    def test_findings(self):
        now=datetime.now(timezone.utc).isoformat()
        scan=dict(status='COMPLETE',enhanced=False,counts={},blockers=[],completed=now,updated=now)
        row=dict(component='rest',expected='test',images=[dict(tags=['tag'],digest='test',pushed=now,media=next(iter(r.MEDIA)))],layers=['one'],config='two',availability={'one':'AVAILABLE','two':'AVAILABLE'},manifestVerified=True,scanPages=[scan])
        self.assertEqual(r.evaluate(row,'test','tag'),'test')
        for mod in [dict(status='FAILED'),dict(counts={'HIGH':10,'MEDIUM':3}),dict(counts={'CRITICAL':1}),dict(blockers=['second-page']),dict(enhanced=True)]:
            self.assertRaises(ValueError,r.evaluate,dict(row,scanPages=[scan,dict(scan,**mod)]),'test','tag')
        self.assertRaises(ValueError,r.evaluate,dict(row,availability={}),'test','tag')
        self.assertRaises(ValueError,r.evaluate,row,'wrong','tag')
    def test_no_access_before_role(self):
        with patch.dict('os.environ',GITHUB_RUN_ID='1111'),patch.object(r,'aws',return_value={'Account':r.ACCOUNT,'Arn':'arn:aws:iam::070786844541:root'}):
            self.assertRaises(ValueError,r.identity,'plan')
