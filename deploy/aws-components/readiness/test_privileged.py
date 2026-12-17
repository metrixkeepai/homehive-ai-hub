import hashlib
import json
import unittest
from datetime import datetime, timezone
from privileged import check

class Checks(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026,12,17,tzinfo=timezone.utc)
        self.web = 'sha256:' + 'ba'*32
        self.r = dict(account='093466102726',region='eu-west-2',host='aws-staging.matrixkeep.com',
            web=self.web,at='2026-12-17T00:00:00Z',
            admin=dict(path='/super-admin',bootstrapEnvNames=[],privilegedLogin='allowed',
                anonymous='denied',ordinaryUser='denied',crossTenant='denied',
                suspensionAfterRestart='preserved',audit='recorded',passwordResetOnRestart='absent',
                browserSecretLeak='absent'),
            routes={name:dict(path=path,mode=mode,method='POST',delivery=200,replay=204,effects=1,
                badSignature=denied,forgedEffects=0,otherTenantEffects=0,wrongMethod=405)
                for name,path,mode,denied in [
                ('stripe','/api/public/payments/webhook','sandbox',400),
                ('nango','/api/internal/spend-events','dev',401)]},
            evidence={k:hashlib.sha256(k.encode()).hexdigest() for k in
                'taskDefinition adminAudit browser stripeDelivery nangoDelivery sideEffects finopsHeaderIsolation routingApproval adminApproval'.split()})

    def verify(self):
        b = json.dumps(self.r).encode()
        check(b,hashlib.sha256(b).hexdigest(),self.web,self.now)

    def test_format(self):
        self.verify()

    def test_invalid(self):
        for section,key,value in [(self.r,'account','other'),(self.r,'at','2026-12-15T00:00:00Z'),
                (self.r['admin'],'bootstrapEnvNames',['SUPER_ADMIN_EMAIL']),
                (self.r['admin'],'suspensionAfterRestart','removed'),
                (self.r['routes']['stripe'],'mode','live'),(self.r['routes']['nango'],'effects',2),
                (self.r['routes']['stripe'],'badSignature',404),(self.r['routes']['nango'],'delivery',503),
                (self.r['routes']['nango'],'effects',True),(self.r['evidence'],'adminApproval','')]:
            old = section[key]
            section[key] = value
            with self.assertRaises(ValueError):
                self.verify()
            section[key] = old
        with self.assertRaises(ValueError):
            check(b'{}','wrong',self.web,self.now)

    def test_bundle(self):
        from tempfile import TemporaryDirectory
        from pathlib import Path
        from privileged import check_bundle
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)/'proof'
            directory.mkdir()
            for key in self.r['evidence']:
                data = json.dumps(dict(account=self.r['account'],web=self.web,kind=key,
                    result='verified',reviewedSourceSha256=self.r['evidence'][key])).encode()
                item = directory/(key+'.json')
                item.write_bytes(data)
                self.r['evidence'][key] = hashlib.sha256(data).hexdigest()
            path = Path(tmp)/'receipt.json'
            path.write_text(json.dumps(self.r))
            args = (path,hashlib.sha256(path.read_bytes()).hexdigest(),self.web,self.now)
            check_bundle(*args)
            item.write_bytes(b'{}')
            with self.assertRaises(ValueError):
                check_bundle(*args)
            item.unlink()
            with self.assertRaises(ValueError):
                check_bundle(*args)
