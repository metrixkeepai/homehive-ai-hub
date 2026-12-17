import unittest
from worker_trace import replay
from pilot_cost import estimate
class Trace(unittest.TestCase):
    def test_idle(self):
        idle=replay(31,[])
        self.assertEqual(idle['launches'],3009)
        self.assertEqual(idle['remaining_minutes'],2264)
    def test_duplicate_and_retry(self):
        x=('connector',1,'lease',1,5)
        y=('connector',2,'lease',2,95)
        z=('mail',1,'lease',1,60)
        self.assertEqual(replay(31,[x,x,y,z])['queue_seconds'],215)
        with self.assertRaises(ValueError): replay(31,[x,('connector',2,'lease',1,5)])
    def test_no_savings_without_idle_slots(self):
        rows=((q,i,str(i),1,60) for q in ['mail','connector'] for i in range(31*288))
        trace=replay(31,rows,310)
        self.assertTrue(trace['over'])
        baseline=estimate(31,310,['mail','connector','tick','review','retention'])
        self.assertEqual(round(trace['aws'],5),round(baseline[1],5))
