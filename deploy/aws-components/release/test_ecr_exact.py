import tempfile
import time
import unittest
from datetime import datetime,timezone
from pathlib import Path
from unittest.mock import patch

import ecr_exact as p


class Missing(Exception):
    pass


class ECR:
    class exceptions:
        ImageNotFoundException = Missing
        ScanNotFoundException = Missing

    def __init__(self):
        self.puts = {}
        self.writes = 0
        self.exists = self.mutable = self.high = self.timeout = False

    def describe_repositories(self,registryId,repositoryNames):
        return dict(repositories=[dict(repositoryName=n,registryId=registryId,
                    repositoryArn=f'arn:aws:ecr:eu-west-2:{registryId}:repository/{n}',
                    imageTagMutability='MUTABLE' if self.mutable and n.endswith('/web') else 'IMMUTABLE',
                    imageScanningConfiguration=dict(scanOnPush=True),
                    encryptionConfiguration=dict(encryptionType='AES256')) for n in repositoryNames])

    def describe_images(self,imageIds,**target):
        name = target['repositoryName']
        if self.exists and name.endswith('/web'):
            return {}
        if name not in self.puts:
            raise Missing()
        item = self.puts[name]
        assert imageIds==[dict(imageDigest=item['imageDigest'])]
        return dict(imageDetails=[dict(target,imageTags=[item['imageTag']],imageDigest=item['imageDigest'],
                    imageManifestMediaType=item['imageManifestMediaType'],imagePushedAt=item['pushed'])])

    def batch_check_layer_availability(self,layerDigests,**target):
        return dict(layers=[dict(layerDigest=layerDigests[0],layerAvailability='UNAVAILABLE')])

    def initiate_layer_upload(self,**args):
        self.writes += 1
        return dict(uploadId='abc',partSize=10485760)

    def upload_layer_part(self,layerPartBlob,partFirstByte,partLastByte,uploadId,**target):
        assert partFirstByte==0 and partLastByte==len(layerPartBlob)-1
        return dict(uploadId=uploadId,lastByteReceived=partLastByte)

    def complete_layer_upload(self,layerDigests,**args):
        return dict(layerDigest=layerDigests[0])

    def put_image(self,**item):
        name = item['repositoryName']
        assert name not in self.puts
        self.puts[name] = dict(item,pushed=datetime.now(timezone.utc).isoformat())
        if self.timeout:
            raise TimeoutError()
        return dict(image=dict(imageId=dict(imageDigest=item['imageDigest'],imageTag=item['imageTag'])))

    def describe_image_scan_findings(self,imageId,maxResults,nextToken=None,**target):
        now = datetime.now(timezone.utc).isoformat()
        return dict(target,imageId=imageId,imageScanStatus={'status':'COMPLETE'},
                    nextToken='second' if not nextToken else None,
                    imageScanFindings=dict(imageScanCompletedAt=now,vulnerabilitySourceUpdatedAt=now,
                    findingSeverityCounts={},findings=[dict(severity='HIGH')] if nextToken and self.high else []))


class Publication(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)/'mk-evidence-oci'
        self.ecr = ECR()
        self.m = p.parse(p.RECORD.read_bytes())

    def run_publish(self):
        items = {p.PREFIX+n:('{}',r['manifest'],{'test':p.RECORD}) for n,r in self.m['images'].items()}
        with patch.object(p,'prepare',return_value=items):
            return p.publish(self.ecr,self.root,self.m,time.time()+120)

    def test_all_scans_required(self):
        result = self.run_publish()
        self.assertEqual(len(result),10)
        self.assertEqual(len(self.ecr.puts),10)
        self.assertEqual(len(list((self.root.parent/'ecr-raw').glob('*.json'))),10)
        self.assertTrue(p.raw(result))

    def test_last_repo_before_writes(self):
        self.ecr.mutable = True
        self.assertRaises(ValueError,self.run_publish)
        self.assertEqual(self.ecr.writes,0)

    def test_existing_tag_before_writes(self):
        self.ecr.exists = True
        self.assertRaises(ValueError,self.run_publish)
        self.assertEqual(self.ecr.writes,0)

    def test_no_second_put(self):
        self.ecr.timeout = True
        self.assertRaises(TimeoutError,self.run_publish)
        self.assertEqual(len(self.ecr.puts),1)

    def test_hidden_high_second_page(self):
        self.ecr.high = True
        self.assertRaises(ValueError,self.run_publish)

    def test_record_and_time(self):
        self.assertRaises(ValueError,p.prepare,self.root,dict(self.m,revision='0'*40))
        self.assertRaises(ValueError,p.publish,self.ecr,self.root,self.m,time.time()-1)
        self.assertRaises(ValueError,p.publish,self.ecr,self.root,self.m,time.time()+2000)
        self.assertEqual(self.ecr.writes,0)

    def test_oci_binding_across_all_candidates(self):
        import gzip
        def blob(data):
            (blobs/p.hashbytes(data)[7:]).write_bytes(data)
            return p.hashbytes(data)
        from oci_export import index,descriptor
        evidence = self.root.with_name('mk-evidence')
        evidence.mkdir()
        rows,images = [],{}
        for name in p.NAMES:
            layout = self.root/name
            blobs = layout/'blobs'/'sha256'
            blobs.mkdir(parents=True)
            layer = name.encode()
            encoded = gzip.compress(layer)
            diffs = [p.hashbytes(layer)]
            config = p.raw(dict(os='linux',architecture='amd64',rootfs=dict(type='layers',diff_ids=diffs)))
            config_id = blob(config)
            doc = p.raw(dict(schemaVersion=2,mediaType=p.OCI+'manifest.v1+json',
                        config=descriptor('config.v1+json',config_id,len(config)),
                        layers=[descriptor('layer.v1.tar+gzip',blob(encoded),len(encoded))]))
            rows.append(f'candidate {name} linux/amd64 {config_id}')
            (layout/'oci-layout').write_bytes(b'{"imageLayoutVersion":"1.0.0"}')
            (layout/'index.json').write_bytes(index(doc))
            (layout/'manifest.json').write_bytes(doc)
            (layout/'config.json').write_bytes(config)
            scan = p.raw(dict(Metadata=dict(ImageID=config_id,DiffIDs=diffs)))
            sbom = p.raw(dict(bomFormat='CycloneDX'))
            (evidence/(name+'.json')).write_bytes(scan)
            (evidence/(name+'.cdx.json')).write_bytes(sbom)
            proofs = dict(scan=p.hashbytes(scan),sbom=p.hashbytes(sbom))
            (layout/'evidence.json').write_bytes(p.raw(proofs))
            images[name] = dict(proofs,manifest=blob(doc),config=config_id)
        (evidence/'images.txt').write_text(chr(10).join(rows))
        m = dict(self.m,images=images)
        record = self.root.parent/'synthetic.json'
        record.write_bytes(p.raw(m))
        with patch.object(p,'RECORD',record), patch.object(p,'PIN',p.hashbytes(p.raw(m))):
            self.assertEqual(len(p.prepare(self.root,m)),10)
            (blobs/p.hashbytes(encoded)[7:]).write_bytes(b'corrupt')
            self.assertRaises(ValueError,p.publish,self.ecr,self.root,m,time.time()+120)
            self.assertEqual(self.ecr.writes,0)
