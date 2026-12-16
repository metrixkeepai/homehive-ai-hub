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
        import registry_recovery as r
        p=change_authority(r.STACK_ID,r.EXPIRED,START)
        self.assertEqual(p['Statement'][1]['Condition']['StringEquals']['cloudformation:ChangeSetName'],[r.EXPIRED.split('/')[-2],r.EXPIRED])
        for stmt in p['Statement'][2:]:
            self.assertEqual(stmt['Condition']['StringEquals']['aws:CalledViaFirst'],'cloudformation.amazonaws.com')
            self.assertNotIn('iam:PassRole',stmt['Action'])

class Recovery(unittest.TestCase):
    def test_scoped_retirement(self):
        import registry_recovery as r
        doc = r.recovery_policy(START,True)['Statement']
        self.assertEqual(len(doc),4)
        self.assertEqual(doc[-1]['Action'],['cloudformation:DeleteChangeSet'])
        self.assertEqual(doc[-1]['Resource'],r.STACK_ID)
        self.assertEqual(doc[-1]['Condition']['StringEquals'],
            {'aws:RequestedRegion':REGION,'cloudformation:ChangeSetName':[r.EXPIRED.split('/')[-2],r.EXPIRED]})
        self.assertEqual(doc[:-1],r.recovery_policy(START)['Statement'])
        for s in doc:
            self.assertEqual(s['Condition']['DateLessThan']['aws:CurrentTime'],START)
            self.assertNotIn('*',s['Resource'])
        for s in doc[:-2]:
            self.assertTrue(all(a.startswith(('iam:Get','iam:List')) for a in s['Action']))

    def test_live_iam_drift(self):
        import registry_recovery as r
        props = original()['Resources']['DeployRole']['Properties']
        trust = props['AssumeRolePolicyDocument']
        trust['Statement'][0]['Principal']['AWS'] = r.operator
        p = props['Policies'][0]['PolicyDocument']
        responses = {'get-role':dict(Role=dict(Arn=r.IAM+'role/'+r.ROLE,AssumeRolePolicyDocument=trust,
            PermissionsBoundary=dict(PermissionsBoundaryArn=r.BOUNDARY))),
            'list-role-policies':dict(PolicyNames=['PlanOnly']),
            'list-attached-role-policies':dict(AttachedPolicies=[]),
            'get-role-policy':dict(PolicyDocument=copy.deepcopy(p)),
            'get-policy':dict(Policy=dict(DefaultVersionId='v1')),
            'get-policy-version':dict(PolicyVersion=dict(IsDefaultVersion=True,Document=p))}
        def call(service, action, *args):
            self.assertEqual(service,'iam')
            return responses[action]
        r.audit(call)
        for k in responses:
            with self.subTest(key=k):
                saved = copy.deepcopy(responses[k])
                if k=='get-role':trust['Statement'][0]['Principal']['AWS']='*'
                elif k=='list-role-policies':responses[k]['PolicyNames'].append('Extra')
                elif k=='list-attached-role-policies':responses[k]['AttachedPolicies'].append({})
                elif k=='get-role-policy':responses[k]['PolicyDocument']['Statement'].pop()
                elif k=='get-policy-version':responses[k]['PolicyVersion']['IsDefaultVersion']=False
                else:continue
                with self.assertRaises(ValueError):r.audit(call)
                responses[k]=saved

    def test_unrelated_preview_blocks(self):
        import registry_recovery as r
        from unittest.mock import patch
        with patch.object(r,'stack'),patch.object(r,'pending',return_value=[r.EXPIRED,'other']),patch.object(r,'cf') as cf:
            with self.assertRaises(ValueError):r.stale()
            cf.assert_not_called()

    def test_restore_after_failure_and_no_apply_on_failed_activation(self):
        import registry_recovery as r
        from unittest.mock import patch,Mock
        with tempfile.TemporaryDirectory() as tmp, patch.multiple(r,HOME=Path(tmp),
                command=Mock(side_effect=[r.EXECUTOR.encode(),b'']*2),
                private_plan=Mock(),retire=Mock(),change=Mock(),finish=Mock(),
                role=Mock(return_value=r.operator),aws=Mock(),confirm=Mock()),patch.object(r.subprocess,'run') as run:
            run.return_value.returncode=1
            r.main('--recover')
            self.assertEqual([c.args[1] for c in r.change.call_args_list],[False,True])
            r.confirm.assert_called_with('TERRAFORM STOPPED')
            r.change.side_effect=ValueError('Expired')
            with self.assertRaises(ValueError):r.main('--recover')
            self.assertEqual(run.call_count,1)

    def test_scope_both_forms_all_phases(self):
        import registry_recovery as r
        for phase in ('retire','open','close'):
            arn = r.EXPIRED if phase=='retire' else r.EXPIRED.replace('open-',phase+'-').replace('155621','173400')
            name = arn.split('/')[-2]
            rules = (r.recovery_policy(START,True) if phase=='retire' else change_authority(r.STACK_ID,arn,START))['Statement']
            write = 'cloudformation:'+('DeleteChangeSet' if phase=='retire' else 'ExecuteChangeSet')
            for action in ['cloudformation:DescribeChangeSet',write]:
                rule, = [s for s in rules if action in s['Action']]
                self.assertEqual(rule['Resource'],r.STACK_ID)
                self.assertEqual(rule['Condition'],{'DateLessThan':{'aws:CurrentTime':START},
                    'StringEquals':({'aws:RequestedRegion':REGION,'cloudformation:ChangeSetName':[name,arn]}
                        if action==write else {'aws:RequestedRegion':REGION})})
            self.assertFalse(any(('cloudformation:ExecuteChangeSet' if phase=='retire' else
                'cloudformation:DeleteChangeSet') in s['Action'] for s in rules))
        for bad in [r.EXPIRED+'*',r.EXPIRED.replace(REGION,'us-east-1'),r.EXPIRED.replace(ACCOUNT,'070786844541'),
                    r.EXPIRED.replace('74925dec2fdd','ffffffffffff'),r.EXPIRED.split('/')[-2]]:
            with self.assertRaises(ValueError):r.change_scope(bad)
        with self.assertRaises(ValueError):change_authority('*',r.EXPIRED,START)

    def test_conditional_probe_pinned(self):
        import registry_recovery as r
        from unittest.mock import Mock
        data=dict(ChangeSetId=r.EXPIRED,ChangeSetName=r.EXPIRED.split('/')[-2],StackId=r.STACK_ID,
                  Status='CREATE_COMPLETE',ExecutionStatus='AVAILABLE')
        call=Mock(return_value=data)
        r.probe(call,r.EXPIRED)
        call.assert_called_once_with('cloudformation','describe-change-set','--stack-name',r.STACK,
                                     '--change-set-name',r.EXPIRED)
        for key in data:
            with self.assertRaises(ValueError):r.probe(Mock(return_value=dict(data,**{key:'other'})),r.EXPIRED)

    def test_window_denial(self):
        from safe_diagnostics import classify
        for reason,label in [('no identity-based policy allows','missing-identity-allow'),
                             ('explicit deny in a service control policy','scp-denial'),
                             ('no permissions boundary allows','boundary-denial'),
                             ('no session policy allows','session-policy-denial')]:
            issue=classify('AccessDenied cloudformation:DeleteChangeSet '+reason+' SECRET_MARKER')
            self.assertEqual(issue['category'],label)
            self.assertEqual(issue['operations'],['DeleteChangeSet'])
            self.assertNotIn('SECRET_MARKER',json.dumps(issue))

class WindowRead(unittest.TestCase):
    def test_forms_are_read_only(self):
        import registry_probe as p
        calls=[]
        def read(service,op,*args):
            self.assertEqual((service,op),('cloudformation','describe-change-set'))
            calls.append(args)
            if args[1]==p.EXPIRED:raise p.Denied('AccessDenied no identity-based policy allows SECRET')
            return dict(StackName=p.STACK,StackId=p.STACK_ID,ChangeSetId=p.EXPIRED,ChangeSetName=p.NAME,
                        Status='CREATE_COMPLETE',ExecutionStatus='AVAILABLE')
        data=p.run_forms(read)
        self.assertEqual(len(set(calls)),5)
        self.assertEqual([k for k,v in data.items() if v['status']=='MATCH'],['name+stackName','name+stackArn'])
        self.assertNotIn('SECRET',json.dumps(data))
        for op in ['execute-change-set','delete-change-set','create-change-set']:
            with self.assertRaises(ValueError):p.client('unused',{})('cloudformation',op)

    def test_wrong_target_stops(self):
        import registry_probe as p
        from unittest.mock import Mock
        with self.assertRaises(ValueError):p.run_forms(Mock(return_value=dict(StackId='another')))
        with self.assertRaises(ValueError):p.identify(Mock(return_value=dict(Account='070786844541')),p.WINDOW)
        self.assertEqual(p.resource('on resource: '+p.STACK_ID+' because'),p.STACK_ID)
        self.assertEqual(p.resource('on resource: SECRET because'),'not identified')

    def test_denied_trail_filter(self):
        import registry_probe as p
        from unittest.mock import Mock
        role=p.WINDOW+'a'*16
        row=dict(eventName='DescribeChangeSet',eventSource='cloudformation.amazonaws.com',recipientAccountId=ACCOUNT,
            awsRegion=REGION,errorCode='AccessDenied',errorMessage='no identity-based policy allows SECRET',
            userIdentity=dict(arn=f'arn:aws:sts::{ACCOUNT}:assumed-role/{role}/matrixkeep-operator'),
            requestParameters=dict(changeSetName=p.EXPIRED,stackName=p.STACK))
        data=p.events(Mock(return_value=dict(Events=[dict(CloudTrailEvent=json.dumps(r)) for r in
            [row,dict(row,recipientAccountId='070786844541'),dict(row,userIdentity={})]])),role)
        self.assertEqual(len(data['denied']),1)
        self.assertEqual(data['denied'][0]['request'],'arn+stackName')
        self.assertNotIn('SECRET',json.dumps(data))

class ConsoleAudit(unittest.TestCase):
    def test_audit_mismatch(self):
        import registry_console_audit as a
        doc=a.access(True,a.EXPIRY)
        self.assertTrue(a.compare(doc)['matchesReviewedDocument'])
        doc['Statement'].reverse()
        self.assertTrue(a.compare(doc)['matchesReviewedDocument'])
        rule=doc['Statement'][0]
        rule['Action'].remove('cloudformation:DescribeChangeSet')
        rule['Condition']['DateLessThan']['aws:CurrentTime']='2026-12-16T16:56:21Z'
        rule['Condition']['StringEquals']['cloudformation:ChangeSetName']='SECRET_MARKER'
        result=a.compare(doc)
        self.assertFalse(result['matchesReviewedDocument'])
        self.assertEqual(result['describe']['literalActionCount'],0)
        self.assertFalse(result['delete']['unexpiredAtProbe'])
        self.assertFalse(result['delete']['nameAndArnMatch'])
        self.assertNotIn('SECRET_MARKER',json.dumps(result))
    def test_console_denial_redacted(self):
        import registry_console_audit as a
        row=dict(eventTime=a.OBSERVED,recipientAccountId=ACCOUNT,awsRegion=REGION,
            eventSource='cloudformation.amazonaws.com',eventName='DescribeChangeSet',
            userIdentity=dict(arn=f'arn:aws:sts::{ACCOUNT}:assumed-role/{a.ROLE}/matrixkeep-operator'),
            errorCode='AccessDenied',errorMessage='SECRET_MARKER no identity-based policy allows',
            requestParameters=dict(changeSetName=a.EXPIRED,stackName=a.STACK))
        self.assertEqual(a.event(row)['request'],'arn+stackName')
        self.assertNotIn('SECRET_MARKER',json.dumps(a.event(row)))
        with self.assertRaises(ValueError):a.event(dict(row,recipientAccountId='070786844541'))

class MemberAudit(unittest.TestCase):
    def test_separate_history_opt_in(self):
        import registry_member_audit as a
        rules=a.grant(START,False)['Statement']
        self.assertEqual(len(rules),1)
        self.assertEqual(rules[0]['Resource'],a.TARGET)
        self.assertNotIn('*',a.TARGET)
        self.assertTrue(all(k.startswith(('iam:Get','iam:List')) for k in rules[0]['Action']))
        extra=a.grant(START,True)['Statement'][1]
        self.assertEqual(extra['Action'],['cloudtrail:LookupEvents'])
        self.assertEqual(extra['Condition']['StringEquals'],{'aws:RequestedRegion':REGION,'aws:PrincipalAccount':ACCOUNT})
        self.assertEqual(extra['Condition']['DateLessThan']['aws:CurrentTime'],START)
    def test_member_identity_and_zero_writes(self):
        import registry_member_audit as a
        from unittest.mock import Mock
        who=dict(Account=ACCOUNT,Arn=f'arn:aws:sts::{ACCOUNT}:assumed-role/AWSReservedSSO_{a.AUDIT}_0123456789abcdef/matrixkeep-operator')
        read=Mock(return_value=dict(who,Account='070786844541'))
        with self.assertRaises(ValueError):a.collect(read,True)
        self.assertEqual(read.call_count,1)
        for trail in (True,False):
            read=Mock(side_effect=[who,dict(Role=dict(Arn=a.TARGET)),dict(PolicyNames=['inline']),
                dict(AttachedPolicies=[]),dict(PolicyDocument=__import__('registry_recovery').access(True,'2026-12-16T18:25:21Z')),dict(Events=[])])
            result=a.collect(read,trail)
            self.assertTrue(result['iam']['matchesInstalledRecovery'])
            self.assertEqual('cloudtrail' in result,trail)
            self.assertEqual(read.call_count,5+int(trail))
            self.assertNotIn('PolicyDocument',json.dumps(result))

class AuditReadGate(unittest.TestCase):
    def test_no_write_authority_until_live_match(self):
        import registry_recovery as r
        from unittest.mock import patch,Mock
        from contextlib import nullcontext
        for fail_at in [1,2,3,4]:
            calls=[]
            def cloud(service,action,*args):
                calls.append(action)
                if len(calls)==fail_at:raise ValueError('Denied')
                return dict(ChangeSetId=r.EXPIRED,ChangeSetName=r.EXPIRED.split('/')[-2],StackName=r.STACK,
                            StackId=r.STACK_ID,Status='CREATE_COMPLETE',ExecutionStatus='AVAILABLE')
            with tempfile.TemporaryDirectory() as d,patch.multiple(r,stack=Mock(),stale=Mock(),
                    window=lambda:nullcontext(cloud),install=Mock(),audit=Mock(),empty=Mock(),confirm=Mock()):
                with self.assertRaises(ValueError):r.retire(Path(d))
                self.assertEqual(calls,(['describe-change-set']*3+['delete-change-set'])[:fail_at])
                self.assertEqual((Path(d)/'read-pass.json').exists(),fail_at>1)
                self.assertEqual(r.install.call_count,1 if fail_at==1 else 2)
                read=r.install.call_args_list[0].args[2]['Statement']
                self.assertEqual([a for s in read for a in s['Action'] if a.startswith('cloudformation:')],
                                 ['cloudformation:DescribeChangeSet'])
                if fail_at>1:
                    write=r.install.call_args_list[1].args[2]['Statement']
                    self.assertEqual(write[:-1],read)
                    self.assertEqual(write[-1]['Condition']['DateLessThan'],read[-1]['Condition']['DateLessThan'])

    def test_missing_preview_stops_before_install(self):
        import registry_recovery as r
        from unittest.mock import patch,Mock
        with patch.multiple(r,stack=Mock(),pending=Mock(return_value=[]),install=Mock()):
            with self.assertRaises(ValueError):r.retire(Path('.'))
            r.install.assert_not_called()

class NamedWrite(unittest.TestCase):
    def test_exact_pair_and_name_reuse(self):
        import registry_recovery as r
        from unittest.mock import Mock
        for arn in [r.EXPIRED,r.EXPIRED.replace('/open-','/close-')]:
            name=arn.split('/')[-2]
            row=dict(StackName=r.STACK,StackId=r.STACK_ID,ChangeSetId=arn,ChangeSetName=name,
                     Status='CREATE_COMPLETE',ExecutionStatus='AVAILABLE')
            read=Mock(return_value=row)
            args=r.named_request(read,arn,r.STACK_ID)
            self.assertEqual(args,['--stack-name',r.STACK_ID,'--change-set-name',name])
            read.assert_called_once_with('cloudformation','describe-change-set',*args)
            for key in list(row)+['RoleARN','NextToken','IncludeNestedStacks']:
                with self.assertRaises(ValueError):
                    r.named_request(Mock(return_value=dict(row,**{key:'other'})),arn,r.STACK_ID)

    def test_saved_read_proof_must_match_grant(self):
        import registry_recovery as r
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp)
            d=home/'mk-recovery-case'
            d.mkdir(mode=0o700)
            end=r.utc(r.now()+timedelta(minutes=20))
            files={'retire.json':r.recovery_policy(end,True),'read-pass.json':dict(account=ACCOUNT,region=REGION,
                stack=r.STACK_ID,change=r.EXPIRED,observed=r.utc(r.now()),role='MatrixKeepRegistryWindow',
                available=True,planSHA256=DIGEST,writes=0)}
            for k,v in files.items():
                (d/k).write_text(json.dumps(v))
                (d/k).chmod(0o600)
            self.assertEqual(r.last_retirement(home),(end,d))
            files['read-pass.json']['planSHA256']='changed'
            (d/'read-pass.json').write_text(json.dumps(files['read-pass.json']))
            with self.assertRaises(ValueError):r.last_retirement(home)

    def test_named_delete_only_once(self):
        import registry_recovery as r
        from contextlib import nullcontext
        from unittest.mock import patch,Mock
        row=dict(StackName=r.STACK,StackId=r.STACK_ID,ChangeSetId=r.EXPIRED,ChangeSetName=r.EXPIRED.split('/')[-2],
                 Status='CREATE_COMPLETE',ExecutionStatus='AVAILABLE')
        read=Mock(return_value=row)
        with tempfile.TemporaryDirectory() as d,patch.multiple(r,window=lambda:nullcontext(read),stack=Mock(),
                stale=Mock(),pending=Mock(return_value=[]),confirm=Mock(),audit=Mock(),empty=Mock()):
            until=r.utc(r.now()+timedelta(minutes=10))
            r.delete_once(until,Path(d))
            with self.assertRaises(FileExistsError):r.delete_once(until,Path(d))
            self.assertEqual([c.args for c in read.call_args_list if c.args[1]=='delete-change-set'],
               [('cloudformation','delete-change-set','--stack-name',r.STACK_ID,'--change-set-name',row['ChangeSetName'])])


class RenewalIncident(unittest.TestCase):
    def test_detect_stale_or_write_policy(self):
        import registry_incident as i
        for end,write,expected in [(i.END,False,True),(i.END,True,False),(i.START,False,False)]:
            self.assertEqual(i.compare(i.r.recovery_policy(end,write))['matchesRenewal'],expected)
    def test_event_at_expiry_and_no_raw_data(self):
        import registry_incident as i
        row=dict(recipientAccountId=i.r.ACCOUNT,awsRegion=i.r.REGION,eventSource='cloudformation.amazonaws.com',
                 eventName='DescribeChangeSet',eventTime=i.END,userIdentity=dict(
                 arn=f'arn:aws:sts::{i.r.ACCOUNT}:assumed-role/example/matrixkeep-operator'),
                 requestParameters=dict(changeSetName=i.r.EXPIRED,stackName=i.r.STACK),errorMessage='hidden')
        e=i.event(row,'example')
        self.assertEqual((e['stack'],e['change'],e['insideGeneratedInterval']),('short','full',False))
        self.assertNotIn('hidden',json.dumps(e))
        self.assertIsNone(i.event(row,'other'))
        self.assertIsNone(i.event(dict(row,awsRegion='us-east-1'),'example'))
        self.assertEqual(i.event(dict(row,requestParameters=None),'example')['change'],'omitted/unknown')
    def test_member_iam_scope(self):
        import registry_incident as i
        calls=[]
        def read(service,op,*args):
            calls.append((service,op))
            return {'Role':{'Arn':i.r.IAM+'role/aws-reserved/sso.amazonaws.com/eu-west-2/example'},
                    'PolicyNames':['inline'],'AttachedPolicies':[],'PolicyDocument':i.r.recovery_policy(i.END)}
        self.assertTrue(i.audit_role(read,'example')['inline'][0]['matchesRenewal'])
        self.assertEqual(calls,[('iam',x) for x in ('get-role','list-role-policies','list-attached-role-policies','get-role-policy')])
        with self.assertRaises(ValueError):i.audit_role(read,'wrong')

class PolicyReadback(unittest.TestCase):
    def test_stale_read_cannot_authorize_retire(self):
        import registry_recovery as r
        end='2026-12-16T22:43:44Z'
        doc=r.recovery_policy(end)
        self.assertTrue(r.saved_matches(json.dumps(doc,sort_keys=True),doc))
        for stale in [r.recovery_policy('2026-12-16T19:25:48Z'),r.recovery_policy(end,True)]:
            self.assertFalse(r.saved_matches(json.dumps(doc),stale))
        for invalid in [b'',b'PROVISIONED',b'{"a":1,"a":2}',b'\xff']:
            self.assertFalse(r.saved_matches(invalid,doc))

    def test_clear_and_recopy_local_only(self):
        import registry_recovery as r
        from unittest.mock import patch,Mock,call
        doc=r.recovery_policy(r.utc(r.now()+r.timedelta(hours=1)))
        with patch.multiple(r,confirm=Mock(),aws=Mock()),patch.object(r.subprocess,'run') as clear,patch.object(
                r.subprocess,'check_output',side_effect=[b'{}',json.dumps(doc).encode()]):
            r.readback(doc)
            clear.assert_called_once_with(['/usr/bin/pbcopy'],input=b'',check=True)
            self.assertEqual(r.confirm.call_args_list,[call('COPIED'),call('RECOPY'),call('COPIED')])
            r.aws.assert_not_called()

    def test_expired_even_if_matching(self):
        import registry_recovery as r
        from unittest.mock import patch
        with patch.object(r.subprocess,'run'),patch.object(r.subprocess,'check_output') as read:
            with self.assertRaises(ValueError):r.readback(r.recovery_policy('2000-01-01T00:00:00Z'))
            read.assert_not_called()
