"""Synthetic rejection tests only. No cloud calls."""
import tempfile
import unittest
from release_manifest import *


class Manifest(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.sha='a'*40
        identity=dict(Account=ACCOUNT,Arn=f'arn:aws:sts::{ACCOUNT}:assumed-role/mk-aws-stg-publish/test')
        self.report=dict(identity=identity,region=REGION,revision=self.sha,repositories={})
        when='2026-12-17T00:00:00Z'
        for name in NAMES:
            folder=self.root/name.split('/')[1]
            folder.mkdir()
            hashes={}
            def write(filename, obj):
                raw=canonical(obj)
                (folder/filename).write_bytes(raw)
                hashes[filename]=digest(raw)
                return hashes[filename]
            layer=digest(name.encode())
            cfg=write('config.json',dict(os='linux',architecture='amd64',rootfs=dict(diff_ids=[layer])))
            image=write('manifest.json',dict(mediaType='application/vnd.oci.image.manifest.v1+json',
                        schemaVersion=2,config=dict(digest=cfg),layers=[dict(digest=layer)]))
            write('trivy.json',dict(Metadata=dict(ImageID=cfg,DiffIDs=[layer]),ArtifactType='container_image',
                  SchemaVersion=2,CreatedAt=when,Results=[dict(Packages=[dict(Name='fixture')])]))
            packages=['base','http2','postgrest','crypton','time-manager','warp']
            bom=dict(bomFormat='CycloneDX',components=[dict(name=n,version='1') for n in packages])
            write('sbom.cdx.json',bom)
            if name.endswith('/rest'):
                pairs=sorted(locked_graph())
                write('cabal.cdx.json',dict(bom,components=[dict(name=n,version=v) for n,v in pairs]))
                write('graph-osv.json',[[dict(package=dict(ecosystem='Hackage',name=n),version=v),{}] for n,v in pairs])
            params=dict(source=REPO,ref=REF,revision=self.sha,evidence=hashes)
            write('provenance.json',dict(_type='https://in-toto.io/Statement/v1',
                  predicateType='https://slsa.dev/provenance/v1',
                  subject=[dict(name=f'{REGISTRY}/{name}',digest=dict(sha256=image[7:]))],
                  predicate=dict(buildDefinition=dict(externalParameters=params),
                  runDetails=dict(metadata=dict(invocationId=REPO+'/actions/runs/42')))))
            repo=dict(registryId=ACCOUNT,repositoryName=name)
            self.report['repositories'][name]=dict(pushedDigest=image,
                repository=dict(**repo,repositoryUri=f'{REGISTRY}/{name}',imageTagMutability='IMMUTABLE',
                imageScanningConfiguration=dict(scanOnPush=True),encryptionConfiguration=dict(encryptionType='AES256')),
                image=dict(imageDetails=[dict(**repo,imageTags=[self.sha],imageDigest=image,imagePushedAt=when)]),
                scan=dict(**repo,imageId=dict(imageDigest=image),imageScanStatus=dict(status='COMPLETE'),
                imageScanFindings=dict(imageScanCompletedAt=when,vulnerabilitySourceUpdatedAt=when,findingSeverityCounts={})))
        self.data=candidate(self.root,self.sha)
        self.pin=digest(canonical(self.data))
        self.row=self.report['repositories']['mk-aws-stg/rest']

    def verify(self):
        return reconcile(self.data,self.pin,self.report)

    def test_exact_set(self):
        self.assertEqual(len(self.verify()['digests']),10)

    def test_retag(self):
        substitute=digest(b'substitute')
        self.row['image']['imageDetails'][0]['imageDigest']=substitute
        self.row['scan']['imageId']['imageDigest']=substitute
        self.row['pushedDigest']=substitute
        with self.assertRaises(ValueError):self.verify()

    def test_authority(self):
        self.pin=digest(b'different')
        with self.assertRaises(ValueError):self.verify()

    def test_repository(self):
        self.row['repository']['imageTagMutability']='MUTABLE'
        with self.assertRaises(ValueError):self.verify()

    def test_scan(self):
        self.row['scan']['imageScanFindings']['findingSeverityCounts']['CRITICAL']=1
        with self.assertRaises(ValueError):self.verify()

    def test_stale(self):
        self.row['scan']['imageScanFindings']['imageScanCompletedAt']='2026-12-16T00:00:00Z'
        with self.assertRaises(ValueError):self.verify()

    def test_evidence(self):
        for filename,change in [('config.json',dict(architecture='arm64')),('trivy.json',dict(Results=[dict(
            Packages=[1],Vulnerabilities=[dict(Severity='HIGH')])])),('sbom.cdx.json',dict(components=[])),
            ('provenance.json',dict(subject=[]))]:
            p=self.root/'auth'/filename
            raw=p.read_bytes()
            p.write_bytes(canonical(dict(parse(raw),**change)))
            with self.assertRaises(ValueError):candidate(self.root,self.sha)
            p.write_bytes(raw)

    def test_truncated_graph_and_matching_scan(self):
        folder=self.root/'rest'
        for filename,key in [('cabal.cdx.json','components'),('graph-osv.json',None)]:
            path=folder/filename
            obj=parse(path.read_bytes())
            (obj[key] if key else obj).pop()
            path.write_bytes(canonical(obj))
        with self.assertRaisesRegex(ValueError,'REST dependencies'):
            candidate(self.root,self.sha)

    def test_graph(self):
        (self.root/'rest'/'graph-osv.json').write_text('[]')
        with self.assertRaises(ValueError):candidate(self.root,self.sha)

    def test_duplicate(self):
        with self.assertRaises(ValueError):parse(b'{"a":1,"a":2}')
