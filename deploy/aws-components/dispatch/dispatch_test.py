"""Offline dispatcher contracts. No AWS clients, credentials or live acceptance."""
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import patch, Mock
import os, sys
import queue_dispatch as q
from test_queue_dispatch import row, env

class Dispatch(TestCase):
    def setUp(self):
        self.client = Mock()
        self.ctx = SimpleNamespace(invoked_function_arn='arn:aws:lambda:eu-west-2:093466102726:function:mk-aws-stg-dispatch:live')
        for guard in [patch.dict(sys.modules, {'boto3':SimpleNamespace(client=lambda *a, **kw:self.client),
              'botocore.config':SimpleNamespace(Config=lambda **kw:kw)}),
              patch.dict(os.environ, dict(env, AWS_REGION=q.REGION,DISPATCH_APPROVED='true'),clear=True),
              patch.object(q.time,'time',return_value=1200)]:
            guard.start()
            self.addCleanup(guard.stop)

    def invoke(self,*rows):
        return q.handler({'Records':list(rows)},self.ctx)

    def test_partial_and_stop(self):
        def run(**kwargs):
            if kwargs['clientToken']==q.prepare([row(600)],1200,env)[0][2]['clientToken']:
                return {'failures':[{'reason':'capacity'}]}
            return {'tasks':[{'taskArn':'offline','taskDefinitionArn':kwargs['taskDefinition'],'clusterArn':kwargs['cluster']}]}
        self.client.run_task.side_effect=run
        result=self.invoke(row(300),row(600),dict(row(600),messageId='dup'),row(900))
        self.assertEqual(result,{'batchItemFailures':[{'itemIdentifier':x} for x in ['600','dup','900']]})
        self.assertEqual(self.client.run_task.call_count,2)

    def test_ambiguous_timeout(self):
        self.client.run_task.side_effect=TimeoutError()
        for _ in range(2):
            with self.assertRaises(TimeoutError):
                self.invoke(row(900))
        a,b=self.client.run_task.call_args_list
        self.assertEqual(a,b)

    def test_activation_and_network(self):
        with self.assertRaises(RuntimeError):
            self.invoke(row(900,'connector'))
        os.environ['DISPATCH_APPROVED']='false'
        with self.assertRaises(RuntimeError):
            self.invoke(row(900))
        self.client.run_task.assert_not_called()

    def test_duplicate_send(self):
        self.client.send_message.return_value={'MessageId':'ok'}
        for _ in range(2):
            q.enqueue_due(self.client,'mail',1150)
        a,b=self.client.send_message.call_args_list
        self.assertEqual(a,b)
        self.assertEqual(a.kwargs['MessageDeduplicationId'],'mail-1200')
        with self.assertRaises(ValueError):
            q.enqueue_due(self.client,'mail',1201)
        self.assertEqual(self.client.send_message.call_count,2)

if __name__=='__main__':
    main()
