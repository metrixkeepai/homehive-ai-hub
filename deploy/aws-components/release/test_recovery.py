import unittest,time
from unittest.mock import patch
from datetime import datetime,timezone
import test_ecr_exact as t
import ecr_exact as p

class Prior(t.ECR):
    def __init__(self,m,count):
        super().__init__()
        self.m=m
        self.old=set(p.NAMES[:count])
        self.epoch=datetime.now(timezone.utc).isoformat()
        self.seen=[]
        self.conflict=self.orphan=self.missing=self.more_tags=self.stale=False
    def describe_images(self,imageIds,**target):
        n=target['repositoryName'].split('/')[1]
        if n not in self.old:
            return super().describe_images(imageIds,**target)
        if self.orphan and 'imageTag' in imageIds[0]:
            raise t.Missing()
        return dict(imageDetails=[dict(target,imageDigest='sha256:'+'0'*64 if self.conflict else self.m['images'][n]['manifest'],
            imageTags=[self.m['revision']]+(['other'] if self.more_tags else []),imagePushedAt=self.epoch,
            imageManifestMediaType=p.OCI+'manifest.v1+json')])
    def batch_check_layer_availability(self,layerDigests,**target):
        row=super().batch_check_layer_availability(layerDigests,**target)
        if not self.missing and target['repositoryName'].split('/')[1] in self.old:
            row['layers'][0]['layerAvailability']='AVAILABLE'
        return row
    def describe_image_scan_findings(self,**kw):
        self.seen.append(kw['repositoryName'])
        r=super().describe_image_scan_findings(**kw)
        if self.stale:r['imageScanFindings']['imageScanCompletedAt']='2020-01-01T00:00:00Z'
        return r

class Recovery(unittest.TestCase):
    def setUp(self):
        self.case=t.Publication()
        self.case.setUp()
        self.addCleanup(self.case.doCleanups)
    def prior(self,n):
        self.case.ecr=Prior(self.case.m,n)
        return self.case.ecr
    def test_reuse_all(self):
        api=self.prior(10)
        result=self.case.run_publish()
        self.assertEqual((len(api.puts),api.writes,len(api.seen)),(0,0,20))
        self.assertTrue(all(r['reused'] and r['scan'] for r in result.values()))
    def test_partial(self):
        api=self.prior(6)
        result=self.case.run_publish()
        self.assertEqual(set(api.puts),{p.PREFIX+n for n in p.NAMES[6:]})
        self.assertEqual(len(result),10)
        self.assertEqual(len(api.seen),20)
    def blocked(self,flag,code):
        api=self.prior(4)
        setattr(api,flag,True)
        with self.assertRaisesRegex(p.EvidenceError,code):self.case.run_publish()
        self.assertEqual((len(api.puts),api.writes),(0,0))
    def test_high(self):self.blocked('high','SCAN_BLOCKING_DETAIL')
    def test_conflict(self):self.blocked('conflict','TAG_CONFLICT')
    def test_orphan(self):self.blocked('orphan','INCONSISTENT_SELECTORS')
    def test_layer(self):self.blocked('missing','REUSE_LAYER_MISSING')
    def test_extra_tags(self):self.blocked('more_tags','TAG_SET')
    def test_time(self):self.blocked('stale','SCAN_PREDATES_PUSH')
    def test_mutable(self):self.blocked('mutable','REGISTRY_POLICY')
