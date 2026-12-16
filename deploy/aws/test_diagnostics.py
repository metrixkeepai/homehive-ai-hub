import json,subprocess,unittest
from unittest.mock import patch
from first_plan import command,plan_args
from safe_diagnostics import report,Stop

class Diagnostics(unittest.TestCase):
    def test_plan_error_is_safe(self):
        secret='NEVER_EMIT_THIS_FAKE_TOKEN'
        detail='operation error STS: GetCallerIdentity, StatusCode: 403 AccessDenied: '+secret
        diag={'severity':'error','summary':'Validating provider credentials','detail':detail,
              'range':{'filename':'foundation.tf','start':{'line':48}},'snippet':{'code':secret}}
        log=(json.dumps({'type':'planned_change','value':secret})+'\n'+json.dumps({'diagnostic':diag})).encode()
        with patch('subprocess.run',return_value=subprocess.CompletedProcess([],1,log,secret.encode())):
            with self.assertRaises(Stop) as got:command(['terraform',*plan_args()],{},'.')
        result=got.exception.payload
        self.assertNotIn(secret,json.dumps(result))
        issue=result['diagnostics'][0]
        self.assertEqual(issue['category'],'permission-denied')
        self.assertEqual(issue['codes'],['AccessDenied'])
        self.assertEqual(issue['source'],'foundation.tf:48')
        self.assertEqual(issue['operations'],['GetCallerIdentity'])
        self.assertEqual(issue['httpStatus'],403)
        self.assertIn('-json',plan_args())
    def test_stderr_and_unstructured(self):
        for text,label in [('ExpiredToken','session-expired'),('bind: address too long','plugin-socket'),
              ('x509: invalid certificate','tls'),('Invalid index','dependency-index'),
              ('failed to load plugin schemas','provider-start'),('unknown','unclassified')]:
            r=report('terraform plan',1,stderr=(text+' /Users/private-name/private-value').encode())
            self.assertEqual(r['diagnostics'][0]['category'],label)
            self.assertNotIn('private',json.dumps(r).replace('Keep raw logs private',''))
    def test_no_arbitrary_summary_or_path(self):
        line=json.dumps({'diagnostic':{'severity':'error','summary':'SECRET','detail':'SECRET','range':{'filename':'SECRET.tf','start':{'line':'SECRET'}}}})
        r=report('terraform plan',1,stderr=line.encode())
        self.assertNotIn('SECRET',json.dumps(r))
    def test_denied_is_never_absent(self):
        with patch('subprocess.run',return_value=subprocess.CompletedProcess([],1,b'',b'AccessDenied')):
            with self.assertRaises(Stop):command(['aws','ecr','describe-repositories'],{},'.')
    def test_content_mismatch(self):
        msg=b'The cached package for registry.terraform.io/hashicorp/aws 6.75.0 does not match any of the checksums recorded in the dependency lock file'
        d=report('terraform plan',1,stderr=msg)['diagnostics'][0]
        self.assertEqual(d['category'],'provider-content-mismatch')
    def test_signed_lock_coverage(self):
        from pathlib import Path
        import re
        data=Path(__file__).with_name('.terraform.lock.hcl').read_text()
        self.assertEqual(re.findall(r'version\s*=\s*"([^"]+)"',data),['6.75.0'])
        self.assertEqual(len(set(re.findall(r'"h1:([^"]+)"',data))),4)
        self.assertEqual(len(set(re.findall(r'"zh:([a-f0-9]{64})"',data))),16)
