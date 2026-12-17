"""Local synthetic archive tests only."""
from io import BytesIO
from unittest import TestCase
from oci_export import *


class Archive(TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.e = Path(folder.name)/'evidence'
        self.e.mkdir()
        self.revision = 'f'*40
        self.layer = b'local test layer'
        diff = [hashbytes(self.layer)]
        self.config = raw(dict(os='linux',architecture='amd64',rootfs=dict(type='layers',diff_ids=diff)))
        ident = hashbytes(self.config)
        (self.e/'images.txt').write_text(''.join(f'candidate {n} linux/amd64 {ident}\n' for n in NAMES))
        for n in NAMES:
            (self.e/(n+'.json')).write_bytes(raw(dict(Metadata=dict(ImageID=ident,DiffIDs=diff))))
            (self.e/(n+'.cdx.json')).write_bytes(raw(dict(bomFormat='CycloneDX')))

    def archive(self, layer):
        file = self.e/'docker.tar'
        with tarfile.open(file,'w') as t:
            for path,b in [('manifest.json',raw([dict(Config='cfg',Layers=['layer'])])),
                           ('cfg',self.config),('layer',layer)]:
                m = tarfile.TarInfo(path)
                m.size = len(b)
                t.addfile(m,BytesIO(b))
        return file

    def test_roundtrip_and_tamper(self):
        for i,name in enumerate(NAMES):
            add(self.e,self.archive(gzip.compress(self.layer) if i%2 else self.layer),name)
        result = verify(self.e,self.revision)
        self.assertFalse(result['published'])
        self.assertEqual(sorted(result['images']),NAMES)
        folder=archive_root(self.e)/'auth'
        digest=parse((folder/'manifest.json').read_bytes())['layers'][0]['digest']
        blob=folder/'blobs'/'sha256'/digest[7:]
        blob.write_bytes(bytes(blob.stat().st_size))
        with self.assertRaises(ValueError):verify(self.e,self.revision)

    def test_invalid_source(self):
        with self.assertRaises(ValueError):add(self.e,self.archive(b'wrong'),'auth')
        with self.assertRaises(ValueError):add(self.e,self.archive(self.layer),'../auth')
        with self.assertRaises(ValueError):add(self.e,self.archive(self.layer),'staging')

    def test_partial_and_repeat(self):
        add(self.e,self.archive(self.layer),'auth')
        with self.assertRaises(ValueError):verify(self.e,self.revision)
        with self.assertRaises(ValueError):add(self.e,self.archive(self.layer),'auth')

    def test_wrong_scan(self):
        (self.e/'auth.json').write_bytes(raw(dict(Metadata=dict(ImageID='wrong'))))
        with self.assertRaises(ValueError):add(self.e,self.archive(self.layer),'auth')
