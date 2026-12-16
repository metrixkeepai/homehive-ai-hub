import copy, unittest
from publish_review import preview,original,datetime,timezone,timedelta,utc
from publish_scans import check,NAMES,REGION,ACCOUNT

class Release(unittest.TestCase):
    def test_minimal_change(self):
        start=datetime(2026,12,16,tzinfo=timezone.utc)
        a,b=original(),preview(start)
        role=b['Resources']['PublishRole']['Properties']
        statements=role['Policies'][0]['PolicyDocument']['Statement']
        self.assertEqual(len(statements),2)
        self.assertEqual(statements[0]['Action'],['ecr:GetAuthorizationToken'])
        self.assertEqual(sorted(statements[1]['Resource']),[f'arn:aws:ecr:{REGION}:{ACCOUNT}:repository/{n}' for n in NAMES])
        for s in statements:
            self.assertEqual(s['Condition']['DateLessThan']['aws:CurrentTime'],utc(start+timedelta(minutes=30)))
            self.assertTrue(all(x.startswith('ecr:') and '*' not in x and 'Delete' not in x for x in s['Action']))
        role['Policies']=a['Resources']['PublishRole']['Properties']['Policies']
        self.assertEqual(a,b)

    def test_scan_contract_only(self):
        tag='a'*40
        d='sha256:'+'b'*64
        report=dict(identity=dict(Account=ACCOUNT,Arn=f'arn:aws:sts::{ACCOUNT}:assumed-role/mk-aws-stg-publish/test'),
                    region=REGION,revision=tag,repositories={})
        for name in NAMES:
            repo=dict(registryId=ACCOUNT,repositoryName=name)
            report['repositories'][name]=dict(pushedDigest=d,
                image=dict(imageDetails=[dict(**repo,imageTags=[tag],imageDigest=d)]),
                scan=dict(**repo,imageId=dict(imageDigest=d),imageScanStatus=dict(status='COMPLETE'),
                          imageScanFindings=dict(imageScanCompletedAt='test',vulnerabilitySourceUpdatedAt='test',findingSeverityCounts={})))
        self.assertEqual(len(check(report)['digests']),10)
        for changes in [dict(registryId='0'),dict(imageScanStatus=dict(status='PENDING')),
                        dict(imageId=dict(imageDigest='other')),dict(imageScanFindings=dict(
                            imageScanCompletedAt='test',vulnerabilitySourceUpdatedAt='test',findingSeverityCounts=dict(HIGH=1)))]:
            bad=copy.deepcopy(report)
            bad['repositories'][NAMES[0]]['scan'].update(changes)
            with self.assertRaises(ValueError):check(bad)
