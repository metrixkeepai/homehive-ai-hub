import unittest
from unittest.mock import patch
from copy import deepcopy
import publication_review as p

RUN='50099000000'
START=p.EXPIRY-p.timedelta(hours=1)
GUID='01234567-1234-4567-890a-0123456789ab'

class Review(unittest.TestCase):
    def setUp(self):
        self.body=p.window(START,RUN)
        self.stack=dict(StackName=p.STACK,StackId=p.EXACT_STACK,
            StackStatus='UPDATE_COMPLETE',Parameters=[dict(ParameterKey=k,ParameterValue=v) for k,v in p.PARAMS.items()])
        name=p.name('open',START,RUN)
        self.change=p.PREFIX+'changeSet/'+name+'/'+GUID
        self.cs=dict(self.stack,ChangeSetName=name,ChangeSetId=self.change,Status='CREATE_COMPLETE',
            ExecutionStatus='AVAILABLE',Capabilities=['CAPABILITY_NAMED_IAM'],
            Changes=[dict(Type='Resource',ResourceChange=dict(LogicalResourceId='PublishRole',PhysicalResourceId=p.ROLE,
                ResourceType='AWS::IAM::Role',Action='Modify',Replacement='False',Scope=['Properties'],
                Details=[dict(Target=dict(Name='Policies',Attribute='Properties',RequiresRecreation='Never'))]))])
    def test_policy_guards_survive_either_order(self):
        a=p.original()
        b=deepcopy(self.body)
        role=b['Resources']['PublishRole']['Properties']
        grant,guard=role['Policies']
        self.assertEqual([grant['PolicyName'],guard['PolicyName']],[p.ROLE,'PendingReview'])
        rows,=grant['PolicyDocument']['Statement']
        denies=guard['PolicyDocument']['Statement']
        self.assertEqual(rows['Resource'],p.ARNS)
        self.assertEqual(denies[0]['NotAction'],rows['Action'])
        self.assertEqual(denies[1]['NotResource'],p.ARNS)
        self.assertEqual(denies[1]['Action'],rows['Action'])
        self.assertTrue(all(x['Effect']=='Deny' for x in denies))
        for k in [p.utc(START),p.utc(START+p.timedelta(minutes=30)),p.REGION,p.ACCOUNT,'*:mk-publish-'+RUN]:
            for row in [rows,denies[2:]]:self.assertIn(k.encode(),p.raw(row))
        role['Policies']=a['Resources']['PublishRole']['Properties']['Policies']
        self.assertEqual(a,b)
    def test_invalid(self):
        for run in ['50096010164',p.RELEASE,'*','0','10000000/']:
            self.assertRaises(ValueError,p.window,START,run)
        self.assertRaises(ValueError,p.window,p.EXPIRY,RUN)
        self.assertRaises(ValueError,p.aws,'cloudformation','execute-change-set')
    def test_scope(self):
        def validate(cs):
            p.validate(cs,self.body,self.stack,self.change,self.cs['ChangeSetName'],self.body)
        validate(self.cs)
        for change in [dict(RoleARN='other'),dict(Tags=[{}]),dict(Changes=[]),dict(NextToken='more'),
                       dict(Parameters=[]),dict(ExecutionStatus='OBSOLETE')]:
            self.assertRaises(ValueError,validate,dict(self.cs,**change))
        for change in [dict(Replacement='True'),dict(PhysicalResourceId='other'),dict(Details=[])]:
            cs=deepcopy(self.cs)
            cs['Changes'][0]['ResourceChange'].update(change)
            self.assertRaises(ValueError,validate,cs)
    def test_readonly(self):
        who=dict(Account=p.ACCOUNT,Arn='arn:aws:sts::'+p.ACCOUNT+':assumed-role/'+p.operator.split('/')[-1]+'/session')
        def reads(src,pending=False):
            return [who,dict(Stacks=[self.stack]),dict(TemplateBody=src),
                    dict(Summaries=[dict(ChangeSetId=self.change,Status='CREATE_COMPLETE',ExecutionStatus='AVAILABLE')] if pending else [])]
        with patch.object(p,'aws') as aws:
            items=reads(p.original(),True)
            archived=[]
            for arn in p.HISTORY:
                label=arn.split('/')[1]
                _,_,_,run,stamp=label.split('-')
                start=p.datetime.strptime(stamp,'%Y%m%d%H%M%S').replace(tzinfo=p.timezone.utc)
                items[-1]['Summaries'].append(dict(ChangeSetId=arn,Status='CREATE_COMPLETE',ExecutionStatus='AVAILABLE'))
                archived.extend([dict(self.cs,ChangeSetId=arn,ChangeSetName=label),dict(TemplateBody=p.window(start,run))])
            complete=items+archived+[items[-1],self.cs,dict(TemplateBody=self.body)]
            for index,bad in [(4,dict(archived[0],ExecutionStatus='OBSOLETE')),(5,dict(TemplateBody=self.body)),(10,dict(Summaries=[]))]:
                corrupt=complete.copy()
                corrupt[index]=bad
                aws.side_effect=corrupt
                self.assertRaises(ValueError,p.inspect,START,RUN,'open',self.change,START)
            aws.side_effect=complete
            archive={}
            receipt,_=p.inspect(START,RUN,'open',self.change,START,archive=archive)
            self.assertEqual({k:p.digest(v['template']) for k,v in archive.items()},p.HISTORY)
            for status in ['DELETE_COMPLETE','EXECUTE_COMPLETE']:
                prior=reads(self.body)
                prior[-1]['Summaries']=[dict(ChangeSetId=next(iter(p.HISTORY)),Status='DELETE_COMPLETE',ExecutionStatus=status)]
                aws.side_effect=prior
                if status=='DELETE_COMPLETE': p.inspect(START,RUN,'restore',None,p.EXPIRY)
                else: self.assertRaises(ValueError,p.inspect,START,RUN,'restore',None,p.EXPIRY)
            self.assertFalse(receipt['authorized'])
            self.assertEqual(receipt['historicalPreviews'],p.HISTORY)
            aws.side_effect=reads(self.body)
            reverse,_=p.inspect(START,RUN,'restore',None,p.EXPIRY)
            self.assertEqual(reverse['targetSHA256'],receipt['sourceSHA256'])
            for records in [reads({},False),reads(p.original(),True)]:
                aws.side_effect=records
                self.assertRaises(ValueError,p.inspect,START,RUN,'open',None,START)
    def test_independent_audit(self):
        import audit_publication as audit
        for template in [p.original(),self.body]:
            props=template['Resources']['PublishRole']['Properties']
            role=dict(props,Arn='arn:aws:iam::'+p.ACCOUNT+':role/'+p.ROLE)
            policies={x['PolicyName']:x['PolicyDocument'] for x in props['Policies']}
            def read(action,*args):
                if action=='get-role':return dict(Role=role)
                if action=='list-attached-role-policies':return dict(AttachedPolicies=[])
                if action=='list-role-policies':return dict(PolicyNames=list(policies))
                return dict(RoleName=p.ROLE,PolicyName=args[-1],PolicyDocument=policies[args[-1]])
            self.assertEqual(audit.audit(read,props),p.digest(policies))
            policies['PendingReview']={}
            self.assertRaises(ValueError,audit.audit,read,props)
