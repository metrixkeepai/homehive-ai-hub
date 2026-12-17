"""Synthetic archives and ephemeral signing keys only."""
import io
import tarfile
import tempfile
import unittest
from pathlib import Path
import test_oci_export
from retained import audit, verify_signature, unpack, raw, hashbytes, assemble
from oci_export import add, verify, NAMES
from release_manifest import locked_graph


class Retained(unittest.TestCase):
    def test_signed_bytes(self):
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from cryptography.hazmat.primitives.serialization import Encoding,PublicFormat
        sk=Ed25519PrivateKey.generate()
        pk=sk.public_key().public_bytes(Encoding.Raw,PublicFormat.Raw)
        doc=b'synthetic review only'
        pin=hashbytes(pk)
        sig=sk.sign(doc)
        verify_signature(doc,pk,pin,sig)
        for content,keyid in [(doc+b'x',pin),(doc,hashbytes(b'other'))]:
            with self.assertRaises(ValueError):
                verify_signature(content,pk,keyid,sig)

    def test_forbidden_paths(self):
        for name,kind in [('mk-evidence/../outside',tarfile.REGTYPE),
                          ('mk-evidence/s',tarfile.SYMTYPE),('/etc/passwd',tarfile.REGTYPE),
                          ('mk-private-review/l',tarfile.LNKTYPE),('other',tarfile.REGTYPE)]:
            f=io.BytesIO()
            with tarfile.open(fileobj=f,mode='w') as tf:
                m=tarfile.TarInfo(name)
                m.type=kind
                tf.addfile(m)
            f.seek(0)
            with tempfile.TemporaryDirectory() as tmp,self.assertRaises(ValueError):
                unpack(f,Path(tmp))

    def test_consistency(self):
        fixture=test_oci_export.Archive()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        base=fixture.e.parent
        folder=base/'mk-evidence'
        fixture.e.rename(folder)
        fixture.e=folder
        sha=fixture.revision
        for name in NAMES:
            scan=dict(SchemaVersion=2,ArtifactType='container_image',CreatedAt='2026-12-17T00:00:00Z',
                      Results=[dict(Packages=[dict(Name='test')])],
                      Metadata=dict(ImageID=hashbytes(fixture.config),DiffIDs=[hashbytes(fixture.layer)]))
            (folder/(name+'.json')).write_bytes(raw(scan))
            (folder/(name+'.cdx.json')).write_bytes(raw(dict(bomFormat='CycloneDX',
                                                    components=[dict(name='fixture',version='1')])))
            add(folder,fixture.archive(fixture.layer),name)
        (folder/'docker.tar').unlink()
        (folder/'oci-index.json').write_bytes(raw(verify(folder,sha)))
        rest=folder/'rest-runtime'
        rest.mkdir()
        (rest/'cabal.cdx.json').write_bytes(raw(dict(components=[dict(name=n,version=v) for n,v in sorted(locked_graph())])))
        osv=[[dict(package=dict(name=n,ecosystem='Hackage'),version=v),{}] for n,v in sorted(locked_graph())]
        for filename in ['current-osv.json','graph-osv.json']:
            (rest/filename).write_bytes(raw(osv))
        assemble(folder,base/'mk-private-review',sha,'23')
        archive=base/'review.tar'
        def package():
            with tarfile.open(archive,'w') as tf:
                for p in base.glob('mk-*'):
                    tf.add(p,arcname=p.name)
            return hashbytes(archive.read_bytes())
        pin=package()
        inventory=audit(archive,sha,'23',pin,inventory_only=True)
        self.assertFalse(inventory['publicationAllowed'])
        self.assertNotIn('destinations',inventory)
        result=audit(archive,sha,'23',pin)
        self.assertEqual(len(result['destinations']),10)
        self.assertFalse(result['published'])
        for run,source in [('24',pin),('23',hashbytes(b'bad'))]:
            with self.assertRaises(ValueError):audit(archive,sha,run,source)
        (base/'mk-private-review/auth/provenance.json').write_text('{}')
        with self.assertRaises(ValueError):audit(archive,sha,'23',package())
