#!/usr/bin/env bash
# Disposable CI fixture only. The default image is the compatibility baseline.
set -euo pipefail
[[ "$RUNNER_ENVIRONMENT" == github-hosted && "$GITHUB_REPOSITORY" == metrixkeepai/homehive-ai-hub && ( "$GITHUB_REF" == refs/heads/feature/aws-staging-native || "$GITHUB_REF" == refs/heads/review/staging-native-delivery-50335977929 ) ]]
python3 - <<'PY'
from pathlib import Path
import os
s=Path('auth-ci.sh').read_text()
line='sql < ../../drizzle/migrations/0000*.sql'
assert s.count(line)==1 and s.count('< auth-smoke.py')==1
s=s.replace(line,line+'\nsql < ../aws-components/contract/contract.sql').replace('< auth-smoke.py','< ../aws-components/contract/check.py')
if os.environ.get('REST_CANDIDATE')=='1':
    old='postgrest/postgrest@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf'
    assert s.count(old)==1
    s=s.replace(old,'mk-local/rest:review')
    assert s.count('--name mk-rest ')==1
    s=s.replace('--name mk-rest ','--memory=256m --memory-swap=256m --cpus=1 --name mk-rest ')
Path('route-ci.sh').write_text(s)
PY
bash route-ci.sh
