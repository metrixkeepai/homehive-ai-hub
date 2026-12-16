#!/bin/bash
# Run from the original reviewed executor checkout. Never switch HEAD.
set -euo pipefail
umask 077
fix=${1:?Missing recovery commit}
mode=${2:---recover}
[[ "$fix" =~ ^[0-9a-f]{40}$ && "$#" -le 2 ]]
case "$mode" in
  --resume|--recover|--restore-only|--audit-restored|--offline) ;;
  *) exit 2 ;;
esac
test "$(git rev-parse HEAD)" = 90eff1ba82b0f09c6df6cb7025774f8f8cacf33e || { echo "Stop: unexpected executor checkout"; exit 1; }
test -z "$(git status --porcelain -- .)" || { echo "Stop: checkout changed"; exit 1; }
git merge-base --is-ancestor "$fix" FETCH_HEAD
git diff --exit-code --quiet HEAD "$fix" -- registry_execute.py owner-registry.sh registry_window.py registry_gate.py .terraform.lock.hcl '*.tf'
folder=$(mktemp -d "$HOME/mk-ecr-fix.XXXXXXXX")
for f in registry_recovery.py registry_authorize.py registry_changes.py safe_diagnostics.py; do
  git show "$fix:deploy/aws/$f" > "$folder/$f"
done
export PYTHONPATH="$PWD"
unset PYTHONHOME BASH_ENV
python3 -B "$folder/registry_recovery.py" --offline
if [[ "$mode" != --offline ]]; then
  python3 -B "$folder/registry_recovery.py" "$mode"
fi
