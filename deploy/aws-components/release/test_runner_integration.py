"""Exercise the unmodified __main__ path. No AWS credentials, GitHub API or real keys."""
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
            env = dict(PATH=os.environ['PATH'], RUNNER_TEMP=str(root), GITHUB_RUN_ID=RUN,
                       GITHUB_SHA=SHA, GITHUB_WORKFLOW_REF=FLOW+'@'+REF, GITHUB_RUN_ATTEMPT='1',
                       GITHUB_ACTOR_ID=str(outbound.OP), RUNNER_ENVIRONMENT='github-hosted',
                       GITHUB_REF=REF, GITHUB_REPOSITORY_ID='1414320559', MK_READER='fixture-only',
                       ACTIONS_ID_TOKEN_REQUEST_URL='https://test.actions.githubusercontent.com/token',
                       ACTIONS_ID_TOKEN_REQUEST_TOKEN='synthetic')
            stack.enter_context(patch.dict(os.environ, env, clear=True))
            stack.enter_context(patch.dict(one_use.APPROVED_PUBLISHERS, {(SHA,RUN):outbound.OWNER}, clear=True))
            stack.enter_context(patch.object(sys, 'argv', [str(script),str(root)]))
            def replace(obj, key, value):
                stack.enter_context(patch.object(obj, key, value))
            replace(one_use, 'RECORD', pin)
            replace(one_use, 'recipient_proof', lambda *args: True)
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
            def reply(run, challenge, token):
                self.assertEqual(token, 'fixture-only')
                self.assertNotIn('MK_READER',os.environ)
                saved = (root/'recipient.json').read_bytes()
                self.assertEqual(saved, json.dumps(challenge,sort_keys=True).encode())
                packet = one_use.wrap_after_authentication(data,SHA,run,json.loads(saved),None,
                    lambda: private.private_bytes(ser.Encoding.PEM,ser.PrivateFormat.PKCS8,ser.NoEncryption()),
                    sealed,FLOW)
                return bytes(384) if fail == 'key' else packet
            replace(outbound, 'read_response', reply)
            (root/'proof.ready').touch()
            calls = []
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
                        return subprocess.CompletedProcess([],1,b'',b'An error occurred (ImageNotFoundException) when calling the DescribeImages operation')
                return subprocess.CompletedProcess([],0,oci.raw(result),b'')
            replace(subprocess,'run',aws)
            claims = dict(iss='https://token.actions.githubusercontent.com',sub=runner.SUB,aud=runner.AUD,
                repository=runner.REPO,repository_id='1414320559',repository_owner_id='340979120',
                ref=REF,ref_type='branch',sha=SHA,actor_id='96831922',actor='MUHAMMEDYOOSUF',
                event_name='push',environment=runner.NAME,run_id=RUN,run_attempt='1',
                workflow_ref=FLOW+'@'+REF,workflow_sha=SHA,runner_environment='github-hosted',
                nbf=time.time()-30,exp=time.time()+60)
            jwt='stub.'+base64.urlsafe_b64encode(oci.raw(claims)).decode()+'.stub'
            opener=stack.enter_context(patch('urllib.request.build_opener'))
            opener.return_value.open.return_value=io.BytesIO(oci.raw(dict(value=jwt)))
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
                if fail=='key':
                    self.assertEqual(calls,[])
            else:
                module['main'](root)
                report=json.loads((root/'publication.json').read_bytes())
                digest=runner.check_scans(report)['digests']
                self.assertEqual(digest,{n:v['manifest'] for n,v in meta['images'].items()})
                self.assertEqual(len(registry.puts),10)
                self.assertEqual(calls.count('describe-image-scan-findings'),20)
                self.assertFalse(report['deployAuthorized'])
                self.assertFalse(report['restorationVerified'])
                self.assertNotIn('never-print-me',str(report))
            self.assertFalse(any(p.is_dir() or p.suffix=='.tmp' for p in root.iterdir()))
        self.assertFalse(root.exists())

    def test_receipt(self): self.exercise()
    def test_bad_response(self): self.exercise('key')
    def test_late_high(self): self.exercise('scan')
