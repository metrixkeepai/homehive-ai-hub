"""Read-only release evidence verifier. A zero exit code never grants a publishing window."""
from adjudicate_49964001365 import (signed, REPO, RECORD, PIN, digest, raw, check,
                                     datetime, timezone)

WORKFLOW=REPO+'/.github/workflows/aws-adjudicate-49964001365.yml'
SOURCE='e96a8308715ea1363ace109176ac58556394add7'
TYPE='https://github.com/'+REPO+'/attestations/scoped-adjudication/v1'
# Recomputed from pinned raw inputs independently of the signing job.
EXPECTED='0b1d3f34d5ba88e94f4ae1a107401ddd3f9b321a80bc995e32c8550ee4b5abcc'

def verify():
    check(digest(RECORD.read_bytes())==PIN,'release changed')
    result,=signed(RECORD,WORKFLOW,SOURCE,TYPE)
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
