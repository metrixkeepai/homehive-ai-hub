"""Read-only release evidence verifier. A zero exit code never grants a publishing window."""
from adjudicate_49964001365 import (signed, REPO, RECORD, PIN, digest, raw, check,
                                     datetime, timezone)

WORKFLOW=REPO+'/.github/workflows/aws-adjudicate-49964001365.yml'
SOURCE='c83972b80c70f8b5c5dc9c45d0cf49c0ea499d09'
TYPE='https://github.com/'+REPO+'/attestations/scoped-adjudication/v1'
# Recomputed from pinned raw inputs independently of the signing job.
EXPECTED='835b641ee5db043ebcdb10c6c2c35b39500da959791ab1349747798002aadc7d'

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
