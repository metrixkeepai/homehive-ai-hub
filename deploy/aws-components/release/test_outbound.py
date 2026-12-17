import unittest,io,os,time,base64,json,hashlib,zipfile,tempfile
from pathlib import Path
from unittest.mock import patch
from outbound import OP,OWNER,FLOW,REF,REPO,names,read_response,identity,public_artifact,remove,record
from one_use import Recipient,label

RUN='50074462106'
SHA='a'*40
def job():
    return dict(id=int(RUN),head_sha=SHA,head_branch=REF[11:],event='push',run_attempt=1,
                actor=dict(id=OP),triggering_actor=dict(id=OP),repository=dict(id=1414320559),
                head_repository=dict(id=1414320559),path=FLOW[len(REPO)+1:],status='in_progress')

class Outbound(unittest.TestCase):
    def test_two_people(self):
        self.assertEqual(identity(job(),RUN),SHA)
        for changes in [dict(actor=dict(id=OWNER)),dict(triggering_actor=dict(id=OWNER)),
                        dict(run_attempt=2),dict(head_branch='main'),dict(event='pull_request'),
                        dict(head_repository=dict(id=7)),dict(path='another.yml')]:
            self.assertRaises(ValueError,identity,dict(job(),**changes),RUN)
    def test_wrong_run(self):
        self.assertRaises(ValueError,identity,job(),'50074462107')
        self.assertRaises(ValueError,names,'../api')
    def test_transport(self):
        recipient=Recipient(record(),SHA,RUN)
        key=os.urandom(32)
        wrapped=recipient._key.public_key().encrypt(key,label(recipient.challenge))
        with patch('urllib.request.build_opener') as op:
            def response(name):
                return io.BytesIO(json.dumps(dict(name=name,value=base64.b64encode(wrapped).decode())).encode())
            op.return_value.open.return_value=response('OTHER')
            self.assertRaises(ValueError,read_response,RUN,recipient.challenge,'github_pat_dummy')
            op.return_value.open.return_value=response(names(RUN)[1])
            packet=read_response(RUN,recipient.challenge,'github_pat_dummy')
            self.assertEqual(recipient.consume(packet),key)
            self.assertRaises(ValueError,recipient.consume,packet)
    def test_expired(self):
        self.assertRaises(TimeoutError,read_response,RUN,dict(expires=0),'github_pat_dummy')
    def test_public_proof_only(self):
        for extra in (False,True):
            buf=io.BytesIO()
            with zipfile.ZipFile(buf,'w') as z:
                z.writestr('recipient.json',b'{}')
                z.writestr('bundle.json',b'synthetic')
                if extra: z.writestr('unexpected',b'fail')
            data=buf.getvalue()
            row=dict(id=1,workflow_run=dict(id=int(RUN)),name='recipient-'+RUN,
                     size_in_bytes=len(data),digest='sha256:'+hashlib.sha256(data).hexdigest(),expired=False)
            with tempfile.TemporaryDirectory() as d,patch('outbound.api',side_effect=[
                    json.dumps(job()),json.dumps(dict(artifacts=[row])),data]):
                if extra: self.assertRaises(ValueError,public_artifact,RUN,Path(d))
                else: self.assertEqual(public_artifact(RUN,Path(d))[1].read_bytes(),b'synthetic')
    def test_cleanup_requires_absence(self):
        with patch('outbound.github',side_effect=OSError),patch('subprocess.check_output',
                return_value=b'[{"variables":[{"name":"EXISTS"}]}]'):
            self.assertRaises(ValueError,remove,'variables','EXISTS')
