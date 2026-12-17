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

class Recovery(unittest.TestCase):
    def test_pinned_request(self):
        import outbound as o
        client='c'*40
        with patch('subprocess.check_output',return_value='\n'.join([client,o.REQUEST_SHA,o.REQUEST_PARENT]).encode()):
            self.assertEqual(o.request_base(o.RECOVERY_RUN,o.REQUEST_SHA,client),o.REQUEST_PARENT)
            self.assertRaises(ValueError,o.request_base,o.RECOVERY_RUN,SHA,client)
            self.assertRaises(ValueError,o.request_base,o.RECOVERY_RUN,o.REQUEST_SHA,SHA)
            self.assertEqual(o.request_base(RUN,SHA,client),client)

    def test_native_reader(self):
        import outbound as o
        from subprocess import CompletedProcess
        def reply(body,code=200):
            return CompletedProcess([],0,json.dumps(body).encode()+b'\n'+str(code).encode())
        token='github_pat_example'
        success=reply(dict(id=OWNER))
        with patch('subprocess.run') as call:
            for bad in ['', 'ghp_example',token+'\nOther: header']:
                self.assertRaises(ValueError,o.reader_check,bad)
            call.assert_not_called()
            call.side_effect=[success,reply(dict(total_count=0,variables=[]))]
            o.reader_check(token)
            for args,kwargs in call.call_args_list:
                self.assertNotIn(token,str(args)+str(kwargs['env']))
                self.assertIn(token.encode(),kwargs['input'])
                self.assertNotIn('-L',args[0])
                self.assertNotIn('-k',args[0])
            for responses,expected in [
                ([reply(dict(id=OP))],'account mismatch'),
                ([reply({},401)],'identity HTTP 401'),
                ([success,reply({},403)],'environment HTTP 403'),
                ([success,reply({},404)],'environment HTTP 404'),
                ([success,reply({},302)],'environment HTTP 302'),
                ([success,reply(dict(total_count=1,variables=[{}]))],'environment response'),
                ([CompletedProcess([],60,b'')],'transport curl 60')]:
                call.side_effect=responses
                self.assertRaises(ValueError,o.reader_check,token)
                self.assertIn(expected,o.stage)

    def test_no_secret_on_reader_failure(self):
        import outbound as o
        from contextlib import ExitStack
        with ExitStack() as stack:
            for name in ['trusted_request','waiting','absent','provenance','extract','verify']:
                stack.enter_context(patch('outbound.'+name))
            stack.enter_context(patch('outbound.api',return_value=json.dumps(dict(job(),status='waiting')).encode()))
            stack.enter_context(patch('sys.stdin.isatty',return_value=True))
            stack.enter_context(patch('getpass.getpass',return_value='ghp_wrong'))
            write=stack.enter_context(patch('outbound.github'))
            self.assertRaises(ValueError,o.owner,SHA,RUN)
            write.assert_not_called()
