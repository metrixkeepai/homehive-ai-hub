import configparser,json,tempfile,unittest
from unittest.mock import patch
from pathlib import Path
import reader_50335977929 as a
r=a.r
class Reader(unittest.TestCase):
    def test_fixed_files(self):
        self.assertEqual(r.sha((r.HERE/'staging-ecr-read-only.json').read_bytes()),a.POLICY)
        self.assertEqual(r.sha((r.HERE.parent/'security/retained-50335977929.json').read_bytes()),r.PIN)
    def test_config(self):
        with tempfile.TemporaryDirectory() as folder:
            h=Path(folder)
            (h/'.aws').mkdir()
            p=h/'.aws/config'
            p.write_text('[profile mk-preview]\nsso_account_id = 093466102726\nsso_role_name = MatrixKeepStagingOperator\nsso_session = operator\n[sso-session operator]\nsso_region = eu-west-2\nsso_start_url = '+a.PORTAL+'\n')
            a.config(h,h/'config')
            c=configparser.RawConfigParser()
            c.read(h/'config')
            self.assertEqual(c.sections(),['sso-session operator','profile mk-audit-read'])
            self.assertEqual(c['profile mk-audit-read']['sso_role_name'],'MatrixKeepECRRead50335977929')
            p.write_text(p.read_text().replace(a.PORTAL,'https://example.invalid'))
            self.assertRaises(ValueError,a.config,h,h/'other')
    def test_forbid_other_identities(self):
        for arn in [r.OP,r.ADMIN,'arn:aws:iam::070786844541:root']:
            with patch.object(a,'valid'),patch.object(r,'aws',return_value={'Arn':arn}) as api:
                self.assertRaisesRegex(ValueError,'unexpected-reader',a.collect,None,{})
                self.assertEqual(api.call_count,1)
    def test_only_reader(self):
        def aws(profile,service,op,*args,**kw):
            self.assertEqual(profile,'mk-audit-read')
            if service=='sts':return {'Arn':r.OP.replace('MatrixKeepStagingOperator',r.READER)}
            self.assertEqual(service,'ecr')
            if op=='describe-images':return {'imageDetails':[]}
            self.assertEqual(op,'describe-repositories')
            raise ValueError('denied')
        with patch.object(a,'valid'),patch.object(r,'aws',side_effect=aws):
            m=json.loads((r.HERE.parent/'security/retained-50335977929.json').read_bytes())
            report=a.collect(None,m)
            self.assertEqual(len(report['inventory']['rows']),10)
            self.assertFalse(report['publicationReceipt'])
