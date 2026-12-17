import unittest,json
from queue_dispatch import prepare,ECS,REGION,ACCOUNT
env={'PUBLIC_SUBNETS':'subnet-'+'1'*17+',subnet-'+'2'*17}
for q in ['connector','mail']:
    env[q.upper()+'_SG']='sg-'+'0'*17
    env[q.upper()+'_TASK']=ECS+'task-definition:mk-aws-stg-'+q+':17'
def row(slot=300,q='mail'):
    return dict(eventSource='aws:sqs',awsRegion=REGION,eventSourceARN=f'arn:aws:sqs:{REGION}:{ACCOUNT}:mk-aws-stg-{q}.fifo',body=json.dumps({'slot':slot}),attributes={'MessageGroupId':q},messageId=str(slot))
class Work(unittest.TestCase):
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
