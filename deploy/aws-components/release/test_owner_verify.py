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

    def test_encrypted_bundle(self):
        from test_oci_export import Archive
        from test_seal import Protection
        from oci_export import verify,add,raw,hashbytes
        from retained import assemble
        import seal,zipfile
        Protection.setUpClass()
        fx=Archive()
        fx.setUp()
        self.addCleanup(fx.doCleanups)
        base=fx.e.parent
        fx.e=fx.e.rename(base/'mk-evidence')
        layer=io.BytesIO()
        with tarfile.open(fileobj=layer,mode='w') as tar:
            for n in v.EXPECTED:
                entry=tarfile.TarInfo(v.EXPECTED[n][0])
                entry.size=len(n)
                entry.mode=0o755
                tar.addfile(entry,io.BytesIO(n.encode()))
        data=layer.getvalue()
        diff=[hashbytes(data)]
        fx.config=raw(dict(os='linux',architecture='amd64',rootfs=dict(type='layers',diff_ids=diff)))
        ident=hashbytes(fx.config)
        (fx.e/'images.txt').write_text(''.join(f'candidate {n} linux/amd64 {ident}\n' for n in v.NAMES))
        for n in v.NAMES:
            (fx.e/(n+'.json')).write_bytes(raw(dict(SchemaVersion=2,Results=[dict(Packages=[{}])],Metadata=dict(ImageID=ident,DiffIDs=diff))))
            (fx.e/(n+'.cdx.json')).write_bytes(raw(dict(bomFormat='CycloneDX',components=[{}])))
            add(fx.e,fx.archive(data),n)
        (fx.e/'docker.tar').unlink()
        index=verify(fx.e,fx.revision)
        (fx.e/'oci-index.json').write_bytes(raw(index))
        rest=fx.e/'rest-runtime'
        rest.mkdir()
        for f in ['cabal.cdx.json','current-osv.json']:
            (rest/f).write_text('{}')
        assemble(fx.e,base/'mk-private-review',fx.revision,'99')
        tar=base/'test.tar'
        with tarfile.open(tar,'w') as out:
            for path in base.glob('mk-*'):
                out.add(path,arcname=path.name)
        sealed=base/'matrixkeep.sealed'
        seal.seal(tar,sealed,Protection.pub,Protection.fp)
        archive=base/'test.zip'
        with zipfile.ZipFile(archive,'w') as z:
            z.write(sealed,sealed.name)
        meta=dict(revision=fx.revision,images={n:dict(row,components=1,packages=1,severity={},blocking=[]) for n,row in index['images'].items()},run='99',tar=hashbytes(tar.read_bytes()),
                  sealed=hashlib.sha256(sealed.read_bytes()).hexdigest(),zip=hashbytes(archive.read_bytes()))
        fake={k:(pair[0],hashlib.sha256(k.encode()).hexdigest()) for k,pair in v.EXPECTED.items()}
        with patch.object(v,'PIN',Protection.fp),patch.dict(v.EXPECTED,fake):
            result=v.inspect(archive,meta,Protection.pem)
            self.assertEqual(result['verifiedImages'],10)
            self.assertFalse(result['approval'])
            with self.assertRaises(ValueError):
                v.inspect(archive,dict(meta,tar='sha256:'+'0'*64),Protection.pem)

    def test_security_metadata(self):
        import copy
        item=dict(manifest='m',config='c',scan='s',sbom='b')
        images={n:item.copy() for n in v.NAMES}
        finding=['CVE-2026-32286','pgproto3','v2.3.3',None]
        expected={n:dict(item,components=1,packages=1,severity={'HIGH':1},blocking=[finding]) for n in v.NAMES}
        def read(name):
            if name.endswith('.cdx.json'):
                return dict(bomFormat='CycloneDX',components=[{}])
            return dict(SchemaVersion=2,Results=[dict(Packages=[{}],Vulnerabilities=[
                dict(Severity='HIGH',VulnerabilityID=finding[0],PkgName=finding[1],InstalledVersion=finding[2])])])
        v.reconcile(images,expected,read)
        for key in expected['auth']:
            bad=copy.deepcopy(expected)
            bad['auth'][key]='DO-NOT-REPORT-THIS'
            with self.assertRaises(ValueError):
                v.reconcile(images,bad,read)
            self.assertEqual(v.STAGE,'auth.'+key)
        for bad in [images,dict(expected,extra={}),dict(expected,auth=dict(expected['auth'],other=0))]:
            with self.assertRaises(ValueError):v.reconcile(images,bad,read)
        self.assertNotIn('private',str(v.stopped(ValueError('private'))))
