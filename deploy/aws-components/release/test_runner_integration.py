"""Exercise the unmodified __main__ path. No AWS credentials, GitHub API or real keys."""
from http.server import HTTPServer, BaseHTTPRequestHandler
from threading import Thread
import base64
import hashlib
import io
import json
import os
import runpy
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

from cryptography.hazmat.primitives import serialization as ser
from cryptography.hazmat.primitives.asymmetric import rsa
import ecr_exact as ecr
import exact_runner as runner
import oci_export as oci
import one_use
import outbound
import seal
import test_ecr_exact
import test_oci_export
import transfer_check as transfer

RUN = '59999999999'
SHA = 'a'*40
FLOW = one_use.PUBLISH_FLOW
REF = one_use.REF


class RunnerIntegration(unittest.TestCase):
    def fixture(self, root):
        sample = test_oci_export.Archive()
        sample.setUp()
        self.addCleanup(sample.doCleanups)
        for name in oci.NAMES:
            oci.add(sample.e, sample.archive(sample.layer), name)
        meta = json.loads(transfer.record())
        meta['images'] = oci.verify(sample.e, meta['revision'])['images']
        plain = root/'synthetic.tar'
        with tarfile.open(plain, 'w') as tar:
            tar.add(sample.e, 'mk-evidence')
            tar.add(oci.archive_root(sample.e), 'mk-evidence-oci')
        meta['tar'] = oci.hashbytes(plain.read_bytes())
        private = rsa.generate_private_key(public_exponent=65537, key_size=3072)
        public = private.public_key()
        meta['ownerPublicKeySHA256'] = seal.fingerprint(public).hex()
        sealed = root/'matrixkeep.sealed'
        seal.seal(plain, sealed, public.public_bytes(ser.Encoding.PEM,
                  ser.PublicFormat.SubjectPublicKeyInfo), meta['ownerPublicKeySHA256'])
        plain.unlink()
        meta['sealed'] = hashlib.sha256(sealed.read_bytes()).hexdigest()
        data = oci.raw(meta)
        path = root/'fixture.json'
        path.write_bytes(data)
        return private, sealed, path, data, meta

    def exercise(self, fail=None):
        with ExitStack() as stack:
            root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
            private, sealed, path, data, meta = self.fixture(root)
            pin = hashlib.sha256(data).hexdigest()
            script = root/'exact_runner.py'
            shutil.copyfile(runner.__file__, script)
            (root/Path(outbound.PUB_PATH).name).write_bytes(oci.raw(outbound.PUBLICATION))
            registry = test_ecr_exact.ECR()
            registry.high = fail == 'scan'
            arn = f'arn:aws:sts::{ecr.ACCOUNT}:assumed-role/{runner.ROLE}/mk-publish-{RUN}'
            identity = dict(Account=ecr.ACCOUNT, Arn=arn)
            env = dict(CHECK_CLI_MODEL=os.getenv('CHECK_CLI_MODEL','0'),PATH=os.environ['PATH'], RUNNER_TEMP=str(root), GITHUB_RUN_ID=RUN,
                       GITHUB_SHA=SHA, GITHUB_WORKFLOW_REF=FLOW+'@'+REF, GITHUB_RUN_ATTEMPT='1',
                       GITHUB_ACTOR_ID=str(outbound.OP), RUNNER_ENVIRONMENT='github-hosted',
                       GITHUB_REF=REF, GITHUB_REPOSITORY_ID='1414320559', MK_READER='github_pat_fixture_only',
                       ACTIONS_ID_TOKEN_REQUEST_URL='https://test.actions.githubusercontent.com/token',
                       ACTIONS_ID_TOKEN_REQUEST_TOKEN='synthetic')
            stack.enter_context(patch.dict(os.environ, env, clear=True))
            stack.enter_context(patch.dict(one_use.APPROVED_PUBLISHERS, {(SHA,RUN):outbound.OWNER}, clear=True))
            stack.enter_context(patch.object(sys, 'argv', [str(script),str(root)]))
            def replace(obj, key, value):
                stack.enter_context(patch.object(obj, key, value))
            replace(one_use, 'RECORD', pin)
            def github(args, **kwargs):
                self.assertEqual(args[0],'gh')
                if args[1]=='attestation':
                    digest=hashlib.sha256(Path(args[3]).read_bytes()).hexdigest()
                    inv='https://github.com/'+runner.REPO+'/actions/runs/'+RUN+'/attempts/1'
                    statement=dict(subject=[dict(name='recipient.json',digest=dict(sha256=digest))],
                        predicate=dict(runDetails=dict(metadata=dict(invocationId=inv))))
                    return oci.raw([dict(verificationResult=dict(statement=statement))])
                repo=dict(id=1414320559)
                actor=dict(id=outbound.OP)
                review=dict(id=outbound.OWNER)
                env_id=one_use.ENV
                base='repos/'+runner.REPO+'/'
                endpoint=base+'actions/runs/'+RUN
                target=base+outbound.ROOT
                return oci.raw({
                    endpoint: dict(id=int(RUN),run_attempt=1,status='in_progress',event='push',
                        head_sha=SHA,path=FLOW[len(runner.REPO)+1:],head_branch=REF[11:],
                        repository=repo,head_repository=repo,actor=actor,triggering_actor=actor),
                    target: dict(id=env_id,deployment_branch_policy=dict(protected_branches=False,
                        custom_branch_policies=True),protection_rules=[dict(type='required_reviewers',
                        prevent_self_review=True,reviewers=[dict(type='User',reviewer=review)])]),
                    target+'/deployment-branch-policies':dict(total_count=1,
                        branch_policies=[dict(type='branch',name=REF[11:])]),
                    endpoint+'/approvals':[dict(state='approved',user=actor if fail=='review' else review,
                        environments=[dict(id=env_id)])]}[args[-1]])
            replace(subprocess,'check_output',github)
            replace(ecr, 'RECORD', path)
            replace(ecr, 'PIN', 'sha256:'+pin)
            replace(transfer, 'verify', lambda bundle: None)
            def receipt(tar, m):
                self.assertEqual(oci.hashbytes(tar.read_bytes()), meta['tar'])
                return dict(verifiedImages=10, verifiedBinaries=m['verifiedBinaries'], approval=False,
                            published=False, run=m['run'], revision=m['revision'], tar=m['tar'])
            replace(transfer, 'receipt', receipt)
            original = runpy.run_path
            # Patch only the signed fixture input boundary. The runner still creates
            # the challenge, writes it, consumes the key, decrypts, extracts and publishes.
            def inputs(folder, sha, run):
                return meta, sealed, one_use.Recipient(data,sha,run,FLOW), root/'stub'
            def reply(req, timeout):
                if req.full_url.startswith('https://test.actions.githubusercontent.com/'):
                    return io.BytesIO(oci.raw(dict(value=jwt)))
                run=RUN
                name=outbound.names(run)[1]
                self.assertTrue(req.full_url.endswith('/variables/'+name))
                self.assertEqual(req.get_header('Authorization'),'Bearer github_pat_fixture_only')
                challenge=json.loads((root/'recipient.json').read_bytes())
                self.assertNotIn('MK_READER',os.environ)
                saved = (root/'recipient.json').read_bytes()
                self.assertEqual(saved, json.dumps(challenge,sort_keys=True).encode())
                packet = one_use.wrap_after_authentication(data,SHA,run,json.loads(saved),None,
                    lambda: private.private_bytes(ser.Encoding.PEM,ser.PrivateFormat.PKCS8,ser.NoEncryption()),
                    sealed,FLOW)
                if fail=='key':
                    packet=bytes(384)
                return io.BytesIO(oci.raw(dict(name=name,value=base64.b64encode(packet).decode())))
            (root/'proof.ready').touch()
            calls = []
            cli_run=subprocess.run
            checked=set()
            def wire(args, op, result, missing=False):
                # Model both request serialization and response parsing. No credentials,
                # signing, DNS calls to AWS, or reliance on generated output skeletons.
                if fail or os.environ.get('CHECK_CLI_MODEL')!='1' or (op,missing) in checked:
                    if missing:
                        return subprocess.CompletedProcess([],1,b'',b'An error occurred (ImageNotFoundException) when calling the DescribeImages operation')
                    return subprocess.CompletedProcess([],0,oci.raw(result),b'')
                checked.add((op,missing))
                action=''.join(part.title() for part in op.split('-'))
                if args[1]=='sts':
                    def xml(row):
                        return ''.join(f'<{k}>'+(xml(v) if isinstance(v,dict) else v)+f'</{k}>' for k,v in row.items())
                    payload=(f'<{action}Response xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><{action}Result>'
                        +xml(result)+f'</{action}Result></{action}Response>').encode()
                else:
                    payload=oci.raw(result)
                received=[]
                class Service(BaseHTTPRequestHandler):
                    def log_message(self,*args): pass
                    def do_POST(self):
                        blob=self.rfile.read(int(self.headers['Content-Length']))
                        received.append((self.headers.get('X-Amz-Target',''),blob))
                        self.send_response(400 if missing else 200)
                        self.send_header('Content-Type','text/xml' if args[1]=='sts' else 'application/x-amz-json-1.1')
                        if missing: self.send_header('x-amzn-errortype','ImageNotFoundException')
                        self.send_header('Content-Length',str(len(payload)))
                        self.end_headers()
                        self.wfile.write(payload)
                with HTTPServer(('127.0.0.1',0),Service) as server:
                    endpoint='http://127.0.0.1:'+str(server.server_port)
                    worker=Thread(target=server.serve_forever,args=(.03,),daemon=True)
                    worker.start()
                    try:
                        proc=cli_run(args+['--endpoint-url',endpoint,'--no-sign-request'],
                            env=dict(PATH=os.environ['PATH'],AWS_EC2_METADATA_DISABLED='true',AWS_MAX_ATTEMPTS='1',
                                AWS_CONFIG_FILE='/dev/null',AWS_SHARED_CREDENTIALS_FILE='/dev/null'),
                            capture_output=True,timeout=20)
                    finally:
                        server.shutdown()
                        worker.join()
                if not received or (proc.returncode and not missing):
                    self.fail('Loopback CLI rejected '+op+' '+proc.stderr.decode()[:180])
                (target,body),=received
                if args[1]=='sts':
                    self.assertIn(('Action='+action).encode(),body)
                else:
                    self.assertTrue(target.endswith('.'+action))
                    if op=='upload-layer-part':
                        self.assertEqual(base64.b64decode(json.loads(body)['layerPartBlob']),Path(args[-1][8:]).read_bytes())
                return proc
            def aws(args, **kwargs):
                self.assertEqual(args[0], 'aws')
                service, op = args[1:3]
                params = json.loads(Path(args[4][7:]).read_bytes())
                calls.append(op)
                if op=='assume-role-with-web-identity':
                    result = dict(SubjectFromWebIdentityToken=runner.SUB,Audience=runner.AUD,
                        Credentials=dict(AccessKeyId='fake',SecretAccessKey='never-print-me',SessionToken='stub',
                        Expiration=runner.datetime.fromtimestamp(time.time()+900,runner.timezone.utc).isoformat()),
                        AssumedRoleUser=dict(Arn=arn))
                elif op=='get-caller-identity':
                    result = identity
                else:
                    self.assertEqual(service,'ecr')
                    if op=='upload-layer-part':
                        params['layerPartBlob']=Path(args[-1][8:]).read_bytes()
                    try:
                        result=getattr(registry,op.replace('-','_'))(**params)
                    except test_ecr_exact.Missing:
                        return wire(args,op,{'__type':'ImageNotFoundException','message':'fixture'},True)
                return wire(args,op,result)
            replace(subprocess,'run',aws)
            claims = dict(iss='https://token.actions.githubusercontent.com',sub=runner.SUB,aud=runner.AUD,
                repository=runner.REPO,repository_id='1414320559',repository_owner_id='340979120',
                ref=REF,ref_type='branch',sha=SHA,actor_id='96831922',actor='MUHAMMEDYOOSUF',
                event_name='push',environment=runner.NAME,run_id=RUN,run_attempt='1',
                workflow_ref=FLOW+'@'+REF,workflow_sha=SHA,runner_environment='github-hosted',
                nbf=time.time()-30,exp=time.time()+60)
            jwt='stub.'+base64.urlsafe_b64encode(oci.raw(claims)).decode()+'.stub'
            opener=stack.enter_context(patch('urllib.request.build_opener'))
            opener.return_value.open.side_effect=reply
            # Run the production entry function with test doubles installed only here.
            module=original(str(script))
            globals_=module['execute'].__globals__
            globals_.update(inputs=inputs,END=time.time()+3600)
            if fail:
                with self.assertRaises(SystemExit):
                    module['main'](root)
                self.assertTrue((root/'failed').exists())
                self.assertFalse((root/'publication.json').exists())
                status=(root/'status').read_text()
                self.assertRegex(status,r'^[a-z-]+:[A-Za-z]+:[a-z_0-9]+\.py:[0-9]+$')
                self.assertNotIn('never-print-me',status)
                if fail=='scan':
                    self.assertIn('auth-scan-blocking-detail:EvidenceError:',status)
                    self.assertEqual(len(registry.puts),10)
                    self.assertIn('describe-image-scan-findings',calls)
                if fail in ('key','review'): self.assertIn('recipient:ValueError:exact_runner.py:',status)
                if fail in ('key','review'):
                    self.assertEqual(calls,[])
            else:
                module['main'](root)
                report=json.loads((root/'publication.json').read_bytes())
                digest=runner.check_scans(report)['digests']
                self.assertEqual(digest,{n:v['manifest'] for n,v in meta['images'].items()})
                if os.environ.get('CHECK_CLI_MODEL')=='1':
                    self.assertEqual(len(checked),11)
                    print('PASS 10 loopback STS and ECR commands plus image-not-found handling')
                self.assertEqual(len(registry.puts),10)
                self.assertEqual(calls.count('describe-image-scan-findings'),20)
                self.assertFalse(report['deployAuthorized'])
                self.assertFalse(report['restorationVerified'])
                self.assertNotIn('never-print-me',str(report))
            self.assertFalse(any(p.is_dir() or p.suffix=='.tmp' for p in root.iterdir()))
        self.assertFalse(root.exists())

    def test_self_review_denied(self): self.exercise('review')
    def test_receipt(self): self.exercise()
    def test_bad_response(self): self.exercise('key')
    def test_late_high(self): self.exercise('scan')
