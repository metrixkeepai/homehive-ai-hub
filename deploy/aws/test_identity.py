import unittest
from identity import ACCOUNT,ROLES,REGION,verify
class Identity(unittest.TestCase):
    def test_exact(self):
        for phase,role in ROLES.items():
            ok={'Account':ACCOUNT,'Arn':f'arn:aws:sts::{ACCOUNT}:assumed-role/{role}/ci-123'}
            verify(ok,phase,REGION)
            for bad in [{},dict(ok,Account='000000000000'),dict(ok,Arn=f'arn:aws:iam::{ACCOUNT}:root'),
                        dict(ok,Arn=ok['Arn'].replace(role,role+'-other')),dict(ok,Arn=ok['Arn']+'/x'),
                        dict(ok,Arn=ok['Arn'].replace(role,'AWSReservedSSO_MatrixKeepStagingDiscovery_32b3fada5ce0a027'))]:
                with self.assertRaises(ValueError):verify(bad,phase,REGION)
            with self.assertRaises(ValueError):verify(ok,phase,'us-east-1')
            with self.assertRaises(ValueError):verify(ok,'unknown',REGION)
