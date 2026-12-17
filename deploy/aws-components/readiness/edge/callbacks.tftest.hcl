mock_provider "aws" {}

variables {
  listener_arn = "arn:aws:elasticloadbalancing:eu-west-2:093466102726:listener/app/mk-aws-stg/0123456789abcdef/0123456789abcdef"
  web_names    = ["APP_ENV"]
}
run "closed_by_default" {
  command = plan
  assert {
    condition     = length(aws_lb_listener_rule.callback) == 0
    error_message = "No unauthorised callback forwarding."
  }
}
run "exact_provider_routes" {
  command = plan
  variables {
    callback_target = "arn:aws:elasticloadbalancing:eu-west-2:093466102726:targetgroup/mk-aws-stg-web/0123456789abcdef"
  }
  assert {
    condition = length(aws_lb_listener_rule.callback) == 2 && alltrue([
      for k, r in aws_lb_listener_rule.callback : (
        r.priority > aws_lb_listener_rule.reject_finops.priority &&
        r.priority < 10 && one(r.action).target_group_arn == var.callback_target &&
        length(r.condition) == 4 &&
        one(flatten([for c in r.condition : [for m in c.http_request_method : one(m.values)]])) == "POST" &&
        one(flatten([for c in r.condition : [for m in c.host_header : one(m.values)]])) == "aws-staging.matrixkeep.com" &&
        one(flatten([for c in r.condition : [for m in c.path_pattern : one(m.values)]])) == (k == "stripe" ? "/api/public/payments/webhook" : "/api/internal/spend-events") &&
        one(flatten([for c in r.condition : [for m in c.http_header : lower(m.http_header_name)]])) == (k == "stripe" ? "stripe-signature" : "x-nango-hmac-sha256")
      )
    ])
    error_message = "Callback destination, method, priority or signature condition mismatch."
  }
}
run "reject_wrong_target" {
  command = plan
  variables {
    callback_target = "arn:aws:elasticloadbalancing:eu-west-2:093466102726:targetgroup/mk-aws-stg-storage/0123456789abcdef"
  }
  expect_failures = [var.callback_target]
}
