import unittest,json,subprocess
from unittest.mock import patch
import staging_readback as r

class Safety(unittest.TestCase):
    def test_policy(self):
        p=json.loads((r.HERE/'staging-ecr-read-only.json').read_text())
        s,=p['Statement']
        self.assertEqual(s['Effect'],'Allow')
        self.assertEqual(sorted(s['Action']),sorted('ecr:'+x for x in 'DescribeImages DescribeImageScanFindings BatchCheckLayerAvailability BatchGetImage DescribeRepositories'.split()))
        self.assertEqual(s['Resource'],['arn:aws:ecr:eu-west-2:093466102726:repository/mk-aws-stg/'+n for n in 'auth connector files gateway mail migrate rest storage tick web'.split()])
        self.assertEqual(s['Condition'],{'DateLessThan':{'aws:CurrentTime':'2026-12-20T07:05:00Z'},'StringEquals':{'aws:PrincipalAccount':'093466102726','aws:RequestedRegion':'eu-west-2'}})
    def test_no_other_credentials_or_writes(self):
        with patch.object(subprocess,'run') as run:
            for args in [('mk-admin','ecr','describe-images'),('mk-bootstrap','sts','get-caller-identity'),('mk-preview','ecr','put-image'),('mk-admin','sso-admin','create-account-assignment'),('mk-preview','ecr','get-download-url-for-layer')]:
                self.assertRaises(ValueError,r.aws,*args)
            run.assert_not_called()
    def test_no_raw_error(self):
        self.assertEqual(r.error(b'private because no identity-based policy allows this'),'missing-allow/identity-based policy')
        self.assertEqual(r.error(b'private with an explicit deny in a service control policy'),'explicit-deny/service control policy')
        self.assertEqual(r.error(b'secret (AccessDeniedException) private'),'AccessDeniedException')
    def test_one_denied_probe(self):
        out={'checks':{}}
        with patch.object(r,'aws',side_effect=[dict(Arn=r.OP),ValueError('denied')]) as calls:
            self.assertFalse(r.check(out,'mk-preview',r.OP,{}))
            self.assertEqual(calls.call_count,2)
            self.assertNotIn('inventory',out)
    def test_identity(self):
        with patch.object(r,'aws',return_value=dict(Arn='arn:aws:iam::070786844541:root')) as calls:
            self.assertFalse(r.check({'checks':{}},'mk-preview',r.OP,{}))
            self.assertEqual(calls.call_count,1)
    def test_pages_and_layers(self):
        doc=json.dumps(dict(layers=[dict(digest='blob')],config=dict(digest='config')))
        digest='sha256:'+r.sha(doc.encode())
        base=dict(registryId=r.ACCOUNT,repositoryName='mk-aws-stg/auth')
        image=dict(base,imageDigest=digest,imageTags=['tag'],imageManifestMediaType='application/vnd.oci.image.manifest.v1+json')
        def call(op,*args):
            if op=='describe-images':return dict(imageDetails=[image])
            if op=='batch-get-image':return dict(images=[dict(base,imageId=dict(imageDigest=digest),imageManifest=doc)])
            if op=='batch-check-layer-availability':return dict(layers=[dict(layerDigest=d,layerAvailability='AVAILABLE') for d in ['config','blob']])
            if op=='describe-image-scan-findings':
                last='--cli-input-json' in args
                return dict(base,imageId=dict(imageDigest=digest),imageScanStatus=dict(status='COMPLETE'),nextToken=None if last else 'next',imageScanFindings=dict(findings=[dict(name='fixture',severity='HIGH')] if last else []))
            self.fail(op)
        m=dict(images=dict(auth=dict(manifest=digest,config='config')),revision='tag')
        row=r.inspect(call,m,'auth')
        self.assertEqual(row['scanPages'][1]['blockers'],[('HIGH','fixture')])
        self.assertEqual(row['availability'],dict(blob='AVAILABLE',config='AVAILABLE'))
        self.assertEqual(row['state'],'exact')
        image['imageTags'].append('unexpected')
        self.assertEqual(r.inspect(call,m,'auth')['state'],'conflict')
    def test_no_image_is_not_denial(self):
        m=dict(images=dict(auth=dict(manifest='sha256:fixture')),revision='tag')
        self.assertEqual(r.inspect(None,m,'auth',dict(imageDetails=[]))['state'],'absent')
