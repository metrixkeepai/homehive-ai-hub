set -euo pipefail
req=deploy/staging/request.json
bash deploy/staging/signed.sh publication publication.json "$(jq -er .receiptRun "$req")" "$(jq -er .receiptSource "$req")"
mv publication.json prior.json
