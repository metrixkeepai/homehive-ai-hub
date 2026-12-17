mock_provider "aws" {}

variables {
  listener_arn = "arn:aws:elasticloadbalancing:eu-west-2:093466102726:listener/app/mk-aws-stg/0123456789abcdef/0123456789abcdef"
  web_names    = ["APP_ENV", "SUPABASE_URL"]
}

run "deny_internal_header" {
  command = plan
  assert {
    condition = (
      aws_lb_listener_rule.reject_finops.priority == 1 &&
      one(aws_lb_listener_rule.reject_finops.action).type == "fixed-response" &&
      one(one(aws_lb_listener_rule.reject_finops.action).fixed_response).status_code == "404" &&
      one(one(aws_lb_listener_rule.reject_finops.condition).http_header).http_header_name == "X-Finops-Tick" &&
      one(one(one(aws_lb_listener_rule.reject_finops.condition).http_header).values) == "*" &&
      output.web_guard.SUPER_ADMIN_EMAIL == "" &&
      output.web_guard.SUPER_ADMIN_RESET_PASSWORD == "false"
    )
    error_message = "Unexpected guard semantics."
  }
}

run "reject_bootstrap" {
  command = plan
  variables {
    web_names = ["SUPER_ADMIN_EMAIL"]
  }
  expect_failures = [var.web_names]
}

run "reject_wrong_listener" {
  command = plan
  variables {
    listener_arn = "arn:aws:elasticloadbalancing:eu-west-2:093466102726:listener/app/other/0123456789abcdef/0123456789abcdef"
  }
  expect_failures = [var.listener_arn]
}
