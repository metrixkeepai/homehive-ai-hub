# Detached review only. No root module call or deployment authority.
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

variable "routing" {
  type = object({
    vpc         = string
    subnets     = list(string)
    app_sg      = string
    certificate = string
  })
  validation {
    condition = (
      can(regex("^vpc-[a-f0-9]{17}$", var.routing.vpc)) &&
      length(var.routing.subnets) == 2 && length(distinct(var.routing.subnets)) == 2 &&
      alltrue([for id in var.routing.subnets : can(regex("^subnet-[a-f0-9]{17}$", id))]) &&
      can(regex("^sg-[a-f0-9]{17}$", var.routing.app_sg)) &&
      can(regex("^arn:aws:acm:eu-west-2:093466102726:certificate/[a-f0-9-]{36}$", var.routing.certificate))
    )
    error_message = "Require dedicated staging network and London certificate."
  }
}

locals {
  host = "aws-staging.matrixkeep.com"
  name = "mk-aws-stg-private"
  routes = {
    web     = { priority = 20, paths = ["/auth/v1/*", "/rest/v1/*"] }
    storage = { priority = 10, paths = ["/storage/v1/*"] }
  }
}

resource "aws_security_group" "private" {
  for_each = toset(["client", "listener"])
  name     = "${local.name}-${each.key}"
  vpc_id   = var.routing.vpc
  lifecycle {
    precondition {
      condition     = data.aws_caller_identity.current.account_id == "093466102726" && data.aws_region.current.region == "eu-west-2"
      error_message = "MatrixKeep London staging only."
    }
  }
}

# Client SG supplements web and replaces jobs for the API-only connector.
# Match the current jobs HTTPS egress without granting any direct DB path.
resource "aws_vpc_security_group_egress_rule" "client" {
  security_group_id = aws_security_group.private["client"].id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}
resource "aws_vpc_security_group_ingress_rule" "https" {
  security_group_id            = aws_security_group.private["listener"].id
  referenced_security_group_id = aws_security_group.private["client"].id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}
resource "aws_vpc_security_group_egress_rule" "gateway" {
  security_group_id            = aws_security_group.private["listener"].id
  referenced_security_group_id = var.routing.app_sg
  ip_protocol                  = "tcp"
  from_port                    = 8081
  to_port                      = 8081
}
resource "aws_vpc_security_group_ingress_rule" "gateway" {
  security_group_id            = var.routing.app_sg
  referenced_security_group_id = aws_security_group.private["listener"].id
  ip_protocol                  = "tcp"
  from_port                    = 8081
  to_port                      = 8081
}

resource "aws_lb" "private" {
  name                       = local.name
  internal                   = true
  load_balancer_type         = "application"
  subnets                    = var.routing.subnets
  security_groups            = [aws_security_group.private["listener"].id]
  idle_timeout               = 360
  drop_invalid_header_fields = true
  desync_mitigation_mode     = "strictest"
}

resource "aws_lb_target_group" "api" {
  for_each    = local.routes
  name        = "${local.name}-${each.key}"
  vpc_id      = var.routing.vpc
  protocol    = "HTTP"
  port        = 8081
  target_type = "ip"
  health_check {
    path    = "/health/ready"
    matcher = "200"
  }
}

resource "aws_lb_listener" "api" {
  load_balancer_arn = aws_lb.private.arn
  protocol          = "HTTPS"
  port              = 443
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.routing.certificate
  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      status_code  = "404"
    }
  }
}
resource "aws_lb_listener_rule" "api" {
  for_each     = local.routes
  listener_arn = aws_lb_listener.api.arn
  priority     = each.value.priority
  condition {
    host_header { values = [local.host] }
  }
  condition {
    path_pattern { values = each.value.paths }
  }
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api[each.key].arn
  }
}

# Creating a hosted zone shadows public resolution immediately. Keep this
# separate from provisioning the listener and registering the healthy targets.
variable "dns_cutover" {
  type    = bool
  default = false
}
resource "aws_route53_zone" "private" {
  count = var.dns_cutover ? 1 : 0
  name  = local.host
  vpc {
    vpc_id     = var.routing.vpc
    vpc_region = "eu-west-2"
  }
  depends_on = [aws_lb_listener_rule.api]
}
resource "aws_route53_record" "private" {
  count   = var.dns_cutover ? 1 : 0
  zone_id = aws_route53_zone.private[0].zone_id
  name    = local.host
  type    = "A"
  alias {
    name                   = aws_lb.private.dns_name
    zone_id                = aws_lb.private.zone_id
    evaluate_target_health = false
  }
}

output "client_sg" {
  value = aws_security_group.private["client"].id
}
output "targets" {
  value      = { for k, group in aws_lb_target_group.api : k => group.arn }
  depends_on = [aws_lb_listener_rule.api]
}
