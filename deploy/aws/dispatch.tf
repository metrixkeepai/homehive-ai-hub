# Queues are part of the reviewed full staging plan only. The VPC precondition
# checks the account, deployment session and infrastructure approval even when
# this module is targeted directly. No Lambda alias is provisioned by bootstrap.
module "dispatch" {
  source         = "../aws-components/dispatch"
  dispatch_alias = null
  depends_on     = [aws_vpc.this]
}
