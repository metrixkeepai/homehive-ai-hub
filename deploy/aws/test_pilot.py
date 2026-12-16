import unittest,json
from decimal import Decimal as D
from pilot_checks import validate_status,TEMPLATE
from pilot_cost import estimate,LIMIT
class Pilot(unittest.TestCase):
    def test_status(self):
        resources={k:'CREATE_COMPLETE' for k in json.loads(TEMPLATE.read_bytes())['Resources']}
        doc=dict(stack='CREATE_COMPLETE',resources=resources)
        encode=lambda d:json.dumps(d).encode()
        self.assertEqual(validate_status(encode(doc))['count'],14)
        for bad in [dict(doc,stack='ROLLBACK_COMPLETE'),dict(doc,resources={}),
            dict(doc,resources=dict(resources,StateBucket='CREATE_IN_PROGRESS')),
            dict(doc,resources=dict(resources,Extra='CREATE_COMPLETE'))]:
            with self.assertRaises(ValueError):validate_status(encode(bad))
        with self.assertRaises(ValueError):validate_status(b'{"stack":"x",'+encode(doc)[1:])
    def test_cost(self):
        jobs=['tick','review','retention','mail','connector']
        n,usd=estimate(31,310,jobs)
        self.assertEqual(n,20865)
        self.assertEqual(round(usd,2),D('74.57'))
        self.assertTrue(estimate(31,310,jobs,180)[1]>usd>LIMIT>estimate(31,320,[])[1])
        self.assertEqual(estimate(31,310,jobs,1)[1],usd)
        self.assertEqual(estimate(28,0,['review'])[0],2)
        with self.assertRaises(ValueError):estimate(30,0,['tick','tick'])
