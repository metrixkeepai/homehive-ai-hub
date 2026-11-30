#!/usr/bin/env bash
set -euo pipefail
cd "$RUNNER_TEMP"
curl --fail --silent --show-error --location --retry 3 --output maestro.zip https://github.com/mobile-dev-inc/Maestro/releases/download/cli-2.12.1/maestro.zip
echo '54dbb0716425626604973cbb374c585ca30272375d9ce15177a1152765ddd9d7  maestro.zip' | shasum -a 256 -c -
unzip -q maestro.zip
chmod +x maestro/bin/maestro
