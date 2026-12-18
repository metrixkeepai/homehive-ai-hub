import unittest,datetime as dt
from recovery_executor import *
T=dt.datetime(2026,12,18,21,tzinfo=timezone.utc)
def sample(phase):
    run='59999999999'
    arn=PREFIX+'changeSet/'+phase+'-publish-'+RELEASE+'-'+run+'-20261218210000/00000000-0000-0000-0000-000000000001'
    return phase,run,T,arn,T-timedelta(minutes=5),T+timedelta(hours=1)
class Executor(unittest.TestCase):
    def test_binding(self):
        for phase in ('open','restore'):
            args=sample(phase)
            rows=policy(*args)['Statement']
            by_id={r['Sid']:r for r in rows}
            self.assertEqual(by_id['ExecutionStart']['Condition']['DateLessThanIfExists']['aws:CurrentTime'],utc(T))
            self.assertEqual(by_id['FreshSession']['Condition']['DateLessThanIfExists']['aws:TokenIssueTime'],utc(args[4]))
            selected=[args[3].split('/')[1],args[3]]
            self.assertEqual(rows[-2]['Condition']['StringEquals'][KEY],selected)
            self.assertEqual(rows[-4]['Condition']['StringNotEqualsIfExists'][KEY],selected)
            self.assertEqual(rows[-2]['Resource'],STACK)
            self.assertEqual(rows[-1]['Resource'],ROLE)
            self.assertTrue(all(r.get('Resource')!='*' for r in rows if r['Effect']=='Allow'))
            for i,val in [(1,'50315531876'),(3,args[3]+'x'),(3,args[3].replace(phase,'other')),(4,T-timedelta(hours=2))]:
                bad=list(args);bad[i]=val
                self.assertRaises(ValueError,policy,*bad)
    def test_restore_after_expiry(self):
        for phase in ('restore','open'):
            args=list(sample(phase));args[-1]=T-timedelta(days=1)
            if phase=='open':self.assertRaises(ValueError,policy,*args)
            else:self.assertTrue(policy(*args))

class SafeReview(unittest.TestCase):
    def test_redaction(self):
        import aws_read,io,contextlib,subprocess
        from unittest.mock import patch
        err=io.StringIO()
        with patch.object(subprocess,'run',return_value=subprocess.CompletedProcess([],1,b'',b'An error occurred (AccessDenied) explicit deny SECRET')),contextlib.redirect_stderr(err):
            self.assertRaises(RuntimeError,aws_read.read,['aws','iam','get-role'],{},1)
        self.assertIn('AccessDenied',err.getvalue())
        self.assertNotIn('SECRET',err.getvalue())
    def test_pending_does_not_mask_iam(self):
        import audit_publication as a
        from unittest.mock import patch
        with patch.object(a.sys,'argv',['test','restored','50315531876','2026-12-18T15:40:00Z','mk-preview']),patch.object(a,'aws_read',return_value=b'{"Account":"093466102726","Arn":"arn:aws:sts::093466102726:assumed-role/AWSReservedSSO_X/test"}'),patch.object(a,'audit',return_value='fixture') as check,patch.object(a.p,'inspect',side_effect=ValueError('pending')):
            self.assertRaisesRegex(ValueError,'pending',a.main)
            check.assert_called_once()
