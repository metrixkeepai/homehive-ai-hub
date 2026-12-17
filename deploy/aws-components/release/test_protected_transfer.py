import unittest, hashlib, zipfile, tempfile, copy, json
from pathlib import Path
import protected_transfer as t

class Transfer(unittest.TestCase):
    def test_sealed(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'a.zip'
            data=b'MK-OCI-v1\0'+bytes.fromhex(t.PIN)+bytes(520)
            inner=hashlib.sha256(data).hexdigest()
            def make(data,extra=False):
                with zipfile.ZipFile(path,'w') as z:
                    z.writestr('matrixkeep.sealed',data)
                    if extra:z.writestr('other',b'')
                return 'sha256:'+hashlib.sha256(path.read_bytes()).hexdigest()
            digest=make(data)
            t.sealed(path,digest,inner)
            with self.assertRaises(ValueError):t.sealed(path,digest,'1'*64)
            with self.assertRaises(ValueError):t.sealed(path,make(data,True),inner)
            with self.assertRaises(ValueError):t.sealed(path,make(data[1:]),inner)
            with self.assertRaises(ValueError):t.sealed(path,digest,inner)

    def test_signer_output(self):
        sha='a'*40
        h=lambda data:hashlib.sha256(data.encode()).hexdigest()
        images={n:{k:'sha256:'+h(n+k) for k in ('manifest','config','sbom','scan')} for n in t.NAMES}
        b=json.dumps(dict(run='8',attempt='1',revision=sha,images=images,approved=False,published=False,
                scanStep='failure',repository=t.REPO,ownerPublicKeySHA256=t.PIN,sealed=h('sealed'),tar='sha256:'+h('tar')))
        d={**{'mk-aws-stg/'+n:h(n+'manifest') for n in t.NAMES},'build-record.json':h(b),
           'matrixkeep.sealed':h('sealed'),'review.tar':h('tar'),'encrypted.zip':h('zip'),'evidence.zip':h('e')}
        rows=[dict(name=k,digest=dict(sha256=v)) for k,v in d.items()]
        def test(rows,revision=sha):
            stmt=dict(predicateType='https://slsa.dev/provenance/v1',subject=rows)
            return t.subjects([dict(verificationResult=dict(statement=stmt))],b.encode(),revision,'8','1','sha256:'+h('zip'),'sha256:'+h('e'))
        self.assertFalse(test(rows)['approved'])
        for i in range(15):
            bad=copy.deepcopy(rows)
            bad[i]['digest']['sha256']='0'*64
            with self.assertRaises(ValueError):test(bad)
        for bad in (rows[1:],rows+rows[:1],[rows[1]]+rows[1:]):
            with self.assertRaises(ValueError):test(bad)
        with self.assertRaises(ValueError):test(rows,'b'*40)
