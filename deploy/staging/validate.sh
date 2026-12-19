set -euo pipefail
export CHECKPOINT_DISABLE=1 AWS_EC2_METADATA_DISABLED=true
terraform -chdir=deploy/aws fmt -check -diff
terraform -chdir=deploy/aws init -input=false -backend=false -lockfile=readonly
terraform -chdir=deploy/aws validate -no-color
terraform -chdir=deploy/aws test -no-color
(cd deploy/aws-components/planning && python3 -B -m unittest -v test_review_plan)
(cd deploy/aws-components/acceptance && python3 -B -m unittest -v test_collect)
(cd deploy/staging && python3 -B -m unittest -v test_delivery)
