import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import wave

import collect as c

class Receipts(unittest.TestCase):
    def evidence(self, content):
        h=c.sha(content)
        (self.run_dir/'evidence'/h).write_bytes(content)
        return h

    def setUp(self):
        root=Path(os.environ.get('MK_FIXTURES',c.SOURCE))
        self.rows=c.inventory(root)
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.run_dir=Path(folder.name)
        (self.run_dir/'evidence').mkdir()
        (self.run_dir/'cases').mkdir()
        self.key=next(iter(self.rows))
        self.release=dict(c.CONTEXT,commit='f'*40,source=self.rows[self.key]['Source'],
            baseline_review=self.evidence(b'review'),deployed='2020-01-01T00:00:00Z',
            images={name:'sha256:'+c.sha(name.encode()) for name in
                    'auth connector files gateway mail migrate rest storage tick web'.split()})
        self.result=dict(id=self.key,status='PASS',utc='2020-01-02T00:00:00Z',
                         proof=self.evidence(b'test fixture'),expected=True,observed=True)
        self.save_release()

    def save_release(self):
        out=json.dumps(self.release).encode()
        (self.run_dir/'release.json').write_bytes(out)
        self.result['release']=c.sha(out)

    def check(self):
        path=self.run_dir/'cases'/(self.result['id']+'.json')
        path.write_text(json.dumps(self.result))
        return c.apply_receipts(self.rows,self.run_dir)

    def test_inventory(self):
        self.assertEqual(len(self.rows),763)
        self.check()
        self.assertEqual(sum(r['Status']=='BLOCKED' for r in self.rows.values()),762)

    def test_dry_run(self):
        out=self.run_dir/'results'
        with patch.object(c,'SOURCE',Path(os.environ.get('MK_FIXTURES',c.SOURCE))), \
             patch.object(c,'ready') as check, patch('sys.argv',['collect.py',str(out)]), \
             patch('sys.stdout',new=io.StringIO()):
            self.assertEqual(c.main(),2)
            check.assert_not_called()
        self.assertEqual(json.loads((out/'summary.json').read_text())['counts'],{'BLOCKED':763})

    def test_reject_wrong_account(self):
        self.release['account']='000000000000'
        self.save_release()
        with self.assertRaises(ValueError): self.check()

    def test_stale_or_wrong_release(self):
        for field,value in [('release','0'*64),('utc','2010-01-02T00:00:00Z'),('observed',1)]:
            old=self.result[field]
            self.result[field]=value
            with self.assertRaises(ValueError): self.check()
            self.result[field]=old

    def test_tamper(self):
        (self.run_dir/'evidence'/self.result['proof']).write_bytes(b'changed')
        with self.assertRaises(ValueError): self.check()

    def test_replay(self):
        self.check()
        self.result['id']=list(self.rows)[1]
        with self.assertRaises(ValueError): self.check()

    def test_applicability(self):
        self.result.update(status='N/A',reason=self.evidence(b'basis'))
        with self.assertRaises(KeyError): self.check()
        self.result['owner_review']=self.evidence(b'independent')
        self.check()
        self.assertEqual(self.rows[self.key]['Status'],'N/A')

    def test_explicit_failure(self):
        self.result.update(status='FAIL',observed=False)
        self.check()
        self.assertEqual(self.rows[self.key]['Defect'],self.result['proof'])

    def test_transcript_only(self):
        self.result.update(id='MK-2cf2756a7a80',audio={})
        with self.assertRaises(ValueError): self.check()
        self.result['audio']={k:self.evidence(b'transcript') for k in c.AUDIO[self.result['id']]}
        with self.assertRaises((wave.Error,EOFError)): self.check()

    def audio_case(self,key):
        # Short PCM fixtures exercise file validation only. They are never live evidence.
        self.result.update(id=key,audio={},sessions={})
        for i,task in enumerate(sorted(c.AUDIO[key])):
            output=io.BytesIO()
            with wave.open(output,'wb') as f:
                f.setparams((1,2,8000,0,'NONE',''))
                f.writeframes(bytes([0,1,0,2,0,3,0,4+i])*2000)
            clip=self.evidence(output.getvalue())
            self.result['audio'][task]=clip
            assertions=c.NEGATIVE_CHECKS.get(task,c.CAPTURE_CHECKS if key==c.CAPTURE else c.REALTIME_CHECKS)
            self.result['sessions'][task]={edition:dict(
                provider='openai',clip=clip,proof=self.evidence((edition+task).encode()),
                checks=dict.fromkeys(assertions,True)) for edition in c.EDITIONS}

    def test_all_four_languages_required(self):
        for key,task in [(c.CAPTURE,'hi'),(c.CAPTURE,'ta'),(c.SERA,'realtime-hi'),(c.SERA,'realtime-ta')]:
            self.audio_case(key)
            self.result['audio'].pop(task)
            with self.assertRaisesRegex(ValueError,'Audio checklist'): self.check()

    def test_capture_proof_required(self):
        self.audio_case(c.CAPTURE)
        record=self.result['sessions']['ta']['business']
        for field in ['asset_reload','document_reload','passport','quota_delta','retry_once','tenant_denial']:
            record['checks'][field]=False
            with self.assertRaisesRegex(ValueError,'session assertion'): self.check()
            record['checks'][field]=True
        self.check()

    def test_capture_cross_binding(self):
        self.audio_case(c.CAPTURE)
        record=self.result['sessions']['hi']['individual']
        record['clip']=self.result['audio']['en']
        with self.assertRaisesRegex(ValueError,'another clip'): self.check()

    def test_duplicate_session(self):
        self.audio_case(c.CAPTURE)
        group=self.result['sessions']['mixed']
        group['individual']['proof']=group['business']['proof']
        with self.assertRaisesRegex(ValueError,'Duplicate session'): self.check()

    def test_realtime_provider(self):
        self.audio_case(c.SERA)
        record=self.result['sessions']['realtime-hi']['enterprise']
        record['provider']='other'
        with self.assertRaisesRegex(ValueError,'Unexpected provider'): self.check()
        record['provider']='bedrock-openai'
        self.check()

    def test_audio_na_rejected(self):
        self.result.update(id=c.CAPTURE,status='N/A',reason=self.evidence(b'reason'),
                           owner_review=self.evidence(b'reviewer'))
        with self.assertRaisesRegex(ValueError,'Mandatory audio'): self.check()

    def test_missing_edition(self):
        self.audio_case(c.CAPTURE)
        self.result['sessions']['quota'].pop('enterprise')
        with self.assertRaisesRegex(ValueError,'Missing edition'): self.check()

    def test_empty_speech(self):
        output=io.BytesIO()
        with wave.open(output,'wb') as f:
            f.setparams((1,2,8000,0,'NONE',''))
            f.writeframes(bytes(16000))
        clip=self.run_dir/'evidence'/self.evidence(output.getvalue())
        with self.assertRaises(ValueError): c.validate_clip(clip,False)
        c.validate_clip(clip,True)

    @patch('collect.http.client.HTTPSConnection')
    def test_no_redirect_or_html(self, connection):
        client=connection.return_value
        client.sock.getpeercert.return_value=b'fixture'
        response=client.getresponse.return_value
        for status,body in [(302,b'go'),(200,b'<html>'),(500,b'err')]:
            response.status=status
            response.read.return_value=body
            with self.assertRaises(ValueError): c.ready()
        client.request.assert_called_with('GET','/health/ready',headers={'Cache-Control':'no-store'})

if __name__=='__main__':
    unittest.main()
