import unittest
from worker_meter import assess

class Cost(unittest.TestCase):
    def setUp(self):
        self.data=dict(account='093466102726',region='eu-west-2',month='2025-01',
                       completeDaysUTC=list(range(1,32)),otherAWS='67.00',ai='3.22',
                       queueAndDispatchIncluded=True,meteredWorkerAWS='1.01',
                       workers={k:[dict(task=f'arn:aws:ecs:eu-west-2:093466102726:task/mk-aws-stg/{i:032x}',
                                    cpu=256,memoryMiB=1024,publicIPv4=True,pullToStopSeconds='1.4',
                                    dueToStartSeconds='3.3')] for i,k in enumerate(('mail','connector','review','retention','tick'))})
    def test_minimum_and_meter(self):
        r=assess(self.data)
        self.assertEqual(r['workers']['mail']['seconds'],60)
        self.assertEqual(r['combined'],'71.23')
        self.data['meteredWorkerAWS']='2.36'
        self.assertTrue(assess(self.data)['requiresCostApproval'])
    def test_incomplete(self):
        for key,val in [('completeDaysUTC',[1]),('account','000000000000'),('queueAndDispatchIncluded',False)]:
            with self.assertRaises(ValueError):assess(dict(self.data,**{key:val}))
    def test_duplicate(self):
        self.data['workers']['mail']*=2
        with self.assertRaises(ValueError):assess(self.data)
