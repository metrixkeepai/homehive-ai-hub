"""Read-only release evidence verifier. A zero exit code never grants a publishing window."""
from adjudicate_49964001365 import (signed, REPO, ROOT, digest, raw, check,
                                     datetime, timezone)

RECORD=ROOT/'retained-50335977929.json'
PIN='a601deb4f77c84bd7e88925f2504664d0f37b4685b05ff5f647b42d86a89c8ed'
WORKFLOW=REPO+'/.github/workflows/aws-clear-50335977929.yml'
SOURCE='ae81812a70c5fad4fd0072e35ca48d71e7f6cc6e'
TYPE='https://github.com/'+REPO+'/attestations/security-clearance/v1'
# Recomputed from pinned raw inputs independently of the signing job.
EXPECTED='319af4ec9906739496e337eaebd0c28a3b8f31bf091dfc5fed10b948d51af390'

def verify(bundle=None):
    check(digest(RECORD.read_bytes())==PIN,'release changed')
    extras=[] if bundle is None else ['--bundle',str(bundle)]
    result,=signed(RECORD,WORKFLOW,SOURCE,TYPE,'--signer-digest',SOURCE,*extras)
    statement=result['verificationResult']['statement']
    subject,=statement['subject']
    check(subject['digest']=={'sha256':PIN} and statement['predicateType']==TYPE,'wrong subject or type')
    p=statement['predicate']
    check(digest(raw(p))==EXPECTED,'decision drift')
    check(datetime.now(timezone.utc)<datetime.fromisoformat(p['validBeforeUTC']),'expired refresh required')
    check(p['publishAuthorized'] is False and p['deployAuthorized'] is False,'invalid scope')
    print('Verified scoped assessment only. No release authority.')

if __name__=='__main__':
    verify()
