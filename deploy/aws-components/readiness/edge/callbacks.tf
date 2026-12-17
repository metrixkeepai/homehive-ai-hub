# Detached preview only. The normal review tree supplies no callback target.
variable "callback_target" {
  type    = string
  default = null
  validation {
    condition     = var.callback_target == null || can(regex("^arn:aws:elasticloadbalancing:eu-west-2:093466102726:targetgroup/mk-aws-stg-web/[a-f0-9]{16}$", var.callback_target))
    error_message = "Only the isolated staging web target group is permitted."
  }
}

locals {
  callbacks = {
    stripe = { path = "/api/public/payments/webhook", header = "Stripe-Signature", priority = 4 }
    nango  = { path = "/api/internal/spend-events", header = "X-Nango-Hmac-Sha256", priority = 5 }
  }
}

# Presence is a routing condition only. Application cryptographic verification
# and environment validation are mandatory. Never rewrite path, body or headers.
resource "aws_lb_listener_rule" "callback" {
  for_each     = var.callback_target == null ? {} : local.callbacks
  depends_on   = [aws_lb_listener_rule.reject_finops]
  listener_arn = var.listener_arn
  priority     = each.value.priority
  action {
    type             = "forward"
    target_group_arn = var.callback_target
  }
  condition {
    host_header { values = ["aws-staging.matrixkeep.com"] }
  }
  condition {
    http_request_method { values = ["POST"] }
  }
  condition {
    path_pattern { values = [each.value.path] }
  }
  condition {
    http_header {
      http_header_name = each.value.header
      values           = ["?*"]
    }
  }
}
