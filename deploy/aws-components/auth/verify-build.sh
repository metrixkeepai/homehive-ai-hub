#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../aws"
exec bash auth-rebuild.sh "$@"
