from pathlib import Path
import hashlib, io, tarfile, tempfile, unittest
from unittest.mock import patch
import owner_verify as v

class Binary(unittest.TestCase):
    def test_layer_identity(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            blobs=root/'blobs/sha256'
            blobs.mkdir(parents=True)
            expected=hashlib.sha256(b'correct').hexdigest()
            layers=[]
            def layer(name,body):
                buf=io.BytesIO()
                with tarfile.open(fileobj=buf, mode='w:gz') as t:
                    m=tarfile.TarInfo(name)
                    m.size=len(body)
                    m.mode=0o755
                    t.addfile(m,io.BytesIO(body))
                digest=hashlib.sha256(buf.getvalue()).hexdigest()
                (blobs/digest).write_bytes(buf.getvalue())
                layers.append(dict(digest='sha256:'+digest))
                (root/'manifest.json').write_bytes(v.raw(dict(layers=layers)))
            with patch.dict(v.EXPECTED,{'test':('bin/tool',expected)}):
                layer('bin/tool',b'old')
                with self.assertRaises(ValueError):v.binary(root,'test')
                layer('./bin/tool',b'correct')
                self.assertEqual(v.binary(root,'test'),expected)
                layer('bin/.wh.tool',b'')
                with self.assertRaises(ValueError):v.binary(root,'test')
                layer('bin/tool',b'correct')
                layer('bin/tool',b'new')
                with self.assertRaises(ValueError):v.binary(root,'test')
