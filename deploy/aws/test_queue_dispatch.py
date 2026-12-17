import unittest,json
from queue_dispatch import prepare,ECS,REGION,ACCOUNT
env={'PUBLIC_SUBNETS':'subnet-'+'1'*17+',subnet-'+'2'*17}
for q in ['connector','mail']:
    env[q.upper()+'_SG']='sg-'+'0'*17
    env[q.upper()+'_TASK']=ECS+'task-definition/mk-aws-stg-'+q+':17'
def row(slot=300,q='mail'):
    return dict(eventSource='aws:sqs',awsRegion=REGION,eventSourceARN=f'arn:aws:sqs:{REGION}:{ACCOUNT}:mk-aws-stg-{q}.fifo',body=json.dumps({'slot':slot}),attributes={'MessageGroupId':q},messageId=str(slot))
class Work(unittest.TestCase):
    def test_task_revision_arn(self):
        arn='arn:aws:ecs:eu-west-2:093466102726:task-definition/mk-aws-stg-mail:17'
        self.assertEqual(prepare([row()],300,env)[0][2]['taskDefinition'],arn)
        for bad in [arn.replace('definition/', 'definition:'),arn.replace('eu-west-2','us-east-1'),arn[:-3]]:
            with self.assertRaises(ValueError):
                prepare([row()],300,dict(env,MAIL_TASK=bad))
    def test_idle(self):
        self.assertEqual(prepare([],900,env),[])
    def test_batch_and_retry(self):
        r=row()
        b=prepare([r,dict(r,messageId='dup'),row(600)],900,env)
        self.assertEqual(len(b),2)
        self.assertEqual(b[0][1],['300','dup'])
        self.assertEqual(b[0][2],prepare([r],950,env)[0][2])
        self.assertNotEqual(b[0][2]['clientToken'],b[1][2]['clientToken'])
    def test_overnight_and_boundaries(self):
        self.assertEqual(len(prepare([row(86400,'connector')],86401,env)),1)
        for r in [row(0),row(3900),row(3301),row(3300,'web'),dict(row(3300),body='{"slot":3300,"command":"x"}'),dict(row(3300),awsRegion='us-east-1')]:
            with self.assertRaises(ValueError):prepare([r],3600,env)
        with self.assertRaises(ValueError):prepare([row()],300,dict(env,MAIL_TASK=env['CONNECTOR_TASK']))

from unittest.mock import MagicMock, patch
from queue_dispatch import sweep

@patch('queue_dispatch.time.time',return_value=1250)
class Sweep(unittest.TestCase):
    def setUp(self):
        self.db,self.sqs=MagicMock(),MagicMock()
        self.cur=self.db.cursor.return_value.__enter__.return_value
        self.cur.fetchone.return_value=('mk_dispatch','matrixkeep','UTC')
        self.cur.fetchall.return_value=[('mail',1200),('connector',1200)]

    def test_identity_failure_cleanup(self,clock):
        self.cur.fetchone.return_value=('unexpected','matrixkeep','UTC')
        with self.assertRaises(RuntimeError):
            sweep(self.db,self.sqs)
        self.db.rollback.assert_called_once()
        self.sqs.send_message.assert_not_called()

    def test_validate_before_first_write(self,clock):
        for second in [('mail',1200),('other',1200),('connector',900)]:
            self.cur.fetchall.return_value=[('mail',1200),second]
            with self.assertRaises(ValueError):
                sweep(self.db,self.sqs)
        self.sqs.send_message.assert_not_called()

    def test_queue_failure_isolation(self,clock):
        self.sqs.send_message.side_effect=[TimeoutError('private detail'),{'MessageId':'ok'}]
        with self.assertRaisesRegex(RuntimeError,'^Unconfirmed wakeup for mail$'):
            sweep(self.db,self.sqs)
        self.assertEqual([c.kwargs['MessageDeduplicationId'] for c in self.sqs.send_message.call_args_list],
                         ['mail-1200','connector-1200'])

    def test_empty_sweep(self,clock):
        self.cur.fetchall.return_value=[]
        self.assertEqual(sweep(self.db,self.sqs),[])
        self.sqs.send_message.assert_not_called()
