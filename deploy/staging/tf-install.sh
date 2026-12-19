set -euo pipefail
curl -fsSL https://releases.hashicorp.com/terraform/1.12.2/terraform_1.12.2_linux_amd64.zip -o "$RUNNER_TEMP/tf.zip"
echo "1eaed12ca41fcfe094da3d76a7e9aa0639ad3409c43be0103ee9f5a1ff4b7437  $RUNNER_TEMP/tf.zip" | sha256sum -c -
unzip -q "$RUNNER_TEMP/tf.zip" terraform -d "$RUNNER_TEMP"
echo "$RUNNER_TEMP" >> "$GITHUB_PATH"
