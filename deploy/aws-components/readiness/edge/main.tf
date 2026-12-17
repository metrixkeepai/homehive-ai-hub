terraform {
  required_version = "= 1.12.2"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "= 6.75.0"
    }
  }
}

variable "listener_arn" {
  type     = string
  nullable = false
  validation {
    condition     = can(regex("^arn:aws:elasticloadbalancing:eu-west-2:093466102726:listener/app/mk-aws-stg/[a-f0-9]{16}/[a-f0-9]{16}$", var.listener_arn))
    error_message = "Only the London MatrixKeep staging ALB listener is eligible."
  }
}

variable "web_names" {
  type     = set(string)
  nullable = false
  validation {
    condition     = alltrue([for key in var.web_names : !startswith(upper(trimspace(key)), "SUPER_ADMIN_")])
    error_message = "Recurring web tasks must never receive privileged bootstrap configuration."
  }
}

# Do not let a provider callback dispatch an internal FinOps task.
# Match on all paths so routing normalization cannot change this decision.
resource "aws_lb_listener_rule" "reject_finops" {
  listener_arn = var.listener_arn
  priority     = 1
  action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      status_code  = "404"
    }
  }
  condition {
    http_header {
      http_header_name = "X-Finops-Tick"
      values           = ["*"]
    }
  }
}

# An empty email explicitly overrides a baked-in default. The startup
# guard returns before reading a password, resetting bans or granting roles.
output "web_guard" {
  value = {
    SUPER_ADMIN_EMAIL          = ""
    SUPER_ADMIN_RESET_PASSWORD = "false"
  }
}
