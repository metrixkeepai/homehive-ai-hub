set -euo pipefail
file="$RUNNER_TEMP/rest-scan.tar"
trap 'rm -f "$file"' EXIT
docker save mk-local/rest:review -o "$file"
docker run --rm -v "$file:/review.tar:ro" aquasec/trivy@sha256:bcc376de8d77cfe086a917230e818dc9f8528e3c852f7b1aff648949b6258d1c image --input /review.tar --scanners vuln --list-all-pkgs --no-progress --format json > proof/final.json
python3 -B deploy/staging/rest_security.py
