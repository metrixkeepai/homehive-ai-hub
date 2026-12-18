import json,os,unittest,time,subprocess,tempfile
from unittest.mock import patch
from pathlib import Path
import exact_runner as x
from one_use import FLOW,PUBLISH_FLOW,Recipient,valid,binding
import outbound as o

RUN='50099000200'
SHA='a'*40
class TestExact(unittest.TestCase):
    def test_replay(self):
        c=Recipient(x.record(),SHA,RUN,PUBLISH_FLOW).challenge
        valid(c,binding(x.record(),SHA,RUN,PUBLISH_FLOW))
        for sha,run,flow in [(SHA,RUN,FLOW),('b'*40,RUN,PUBLISH_FLOW),(SHA,'50099000201',PUBLISH_FLOW)]:
            self.assertRaises(ValueError,valid,c,binding(x.record(),sha,run,flow))
        self.assertRaises(ValueError,binding,x.record(),SHA,RUN,'untrusted')
        script=Path(__file__).with_name('request-publication.sh').read_text()
        self.assertIn("'"+json.dumps(o.PUBLICATION,separators=(',',':'))+"'",script)
    def test_permissions(self):
        c=dict(iss='https://token.actions.githubusercontent.com',sub=x.SUB,aud=x.AUD,
            repository=x.REPO,repository_id='1414320559',repository_owner_id='340979120',
            ref=x.REF,ref_type='branch',sha=SHA,actor_id='96831922',actor='MUHAMMEDYOOSUF',
            event_name='push',environment=x.NAME,run_id=RUN,run_attempt='1',
            workflow_ref=PUBLISH_FLOW+'@'+x.REF,workflow_sha=SHA,runner_environment='github-hosted',
            nbf=time.time()-50,exp=time.time()+50)
        x.claims(c,RUN,SHA)
        for k in list(c):
            self.assertRaises(ValueError,x.claims,dict(c,**{k:0 if k=='exp' else time.time()+500 if k=='nbf' else 'other'}),RUN,SHA)
    def test_cli(self):
        with tempfile.TemporaryDirectory() as t,patch.dict(os.environ,RUNNER_TEMP=t):
            def fake(args,**kw):
                self.assertIn('--no-paginate',args)
                self.assertNotIn('FAKE-CREDENTIAL',str(args))
                if 'upload-layer-part' in args:
                    self.assertEqual(Path(args[-1][8:]).read_bytes(),b'FAKE-CREDENTIAL')
                    return subprocess.CompletedProcess([],0,b'{}',b'')
                return subprocess.CompletedProcess([],1,b'',b'An error occurred (ImageNotFoundException) when calling the DescribeImages operation')
            with patch('subprocess.run',side_effect=fake) as proc:
                e=x.ECR({})
                e.upload_layer_part(layerPartBlob=b'FAKE-CREDENTIAL')
                self.assertRaises(e.exceptions.ImageNotFoundException,e.describe_images)
                self.assertRaises(ValueError,e.put_image)
                self.assertEqual(proc.call_count,3)
                self.assertRaises(ValueError,getattr,e,'delete_repository')
            self.assertFalse(list(Path(t).iterdir()))

    def test_bad_clearance_stops_before_recipient(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(x,'Recipient') as recipient:
            folder=Path(tmp)
            (folder/'clearance.zip').write_bytes(b'invalid')
            self.assertRaises(ValueError,x.inputs,folder,SHA,RUN)
            self.assertEqual((folder/'status').read_text(),'clearance-archive')
            recipient.assert_not_called()
