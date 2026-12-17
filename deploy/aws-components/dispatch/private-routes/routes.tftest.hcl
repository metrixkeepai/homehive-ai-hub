mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "093466102726" }
  }
  mock_data "aws_region" {
    defaults = { region = "eu-west-2" }
  }
}
variables {
  routing = {
    vpc         = "vpc-00000000000000001"
    subnets     = ["subnet-00000000000000001", "subnet-00000000000000002"]
    app_sg      = "sg-00000000000000001"
    certificate = "arn:aws:acm:eu-west-2:093466102726:certificate/00000000-0000-0000-0000-000000000000"
  }
}
run "private_only" {
  command = plan
  assert {
    condition     = aws_lb.private.internal && aws_lb_listener.api.protocol == "HTTPS" && aws_lb_listener.api.port == 443 && aws_lb_listener.api.default_action[0].fixed_response[0].status_code == "404"
    error_message = "Require internal TLS with a closed default."
  }
  assert {
    condition     = length(aws_route53_zone.private) == 0 && length(aws_route53_record.private) == 0
    error_message = "No DNS shadowing before target acceptance."
  }
  assert {
    condition     = length(aws_lb_listener_rule.api) == 2 && local.host == "aws-staging.matrixkeep.com" && join(",", local.routes.storage.paths) == "/storage/v1/*" && join(",", local.routes.web.paths) == "/auth/v1/*,/rest/v1/*"
    error_message = "Only the three required API prefixes may be exposed."
  }
}
run "private_zone" {
  command = plan
  variables {
    dns_cutover = true
  }
  assert {
    condition     = one(aws_route53_zone.private[0].vpc).vpc_id == var.routing.vpc && aws_route53_record.private[0].name == local.host
    error_message = "Require private resolution scoped to this VPC."
  }
}
run "reject_different_account" {
  command = plan
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "000000000000" }
  }
  expect_failures = [aws_security_group.private["listener"], aws_security_group.private["client"]]
}
