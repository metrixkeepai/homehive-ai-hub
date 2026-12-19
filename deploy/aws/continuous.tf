# Separate preparation, migration, service start and external callback activation.
variable "continuous_stage" {
  type    = string
  default = "off"
  validation {
    condition     = contains(["off", "prepare", "serve", "accept"], var.continuous_stage)
    error_message = "Unknown continuous staging phase."
  }
}
variable "reviewed_monthly_usd" {
  type    = number
  default = 0
}
variable "worker_seconds" {
  type    = number
  default = 90
  validation {
    condition     = var.worker_seconds >= 60
    error_message = "Linux task minimum is one billed minute."
  }
}
locals {
  continuous = var.continuous_stage != "off"
  serving    = contains(["serve", "accept"], var.continuous_stage)
  accepting  = var.continuous_stage == "accept"
  # Pilot 31-day model, replacing event-driven launches with five scheduled jobs.
  # Add private ALB, private DNS, incremental API reads and half-vCPU web trial.
  # No FIFO polling in scheduled mode. Retain scheduler allowance and charge queues if activated.
  forecast = 123.88 - 0.66 + (20865 * var.worker_seconds - 5241 * 90) * local.worker_hour / 3600 + 744 * (0.02646 + 0.0084 * 0.10 - 0.04656 / 2) + 0.50 + 0.60
  reserved = max(local.forecast, var.reviewed_monthly_usd) * 1.10
  inside   = local.continuous ? toset(["web", "storage"]) : toset([])
}
resource "aws_security_group" "inside" {
  count  = local.continuous ? 1 : 0
  name   = "${local.name}-inside"
  vpc_id = aws_vpc.this.id
}
resource "aws_vpc_security_group_ingress_rule" "inside" {
  for_each                     = local.continuous ? toset(["app", "jobs"]) : toset([])
  security_group_id            = aws_security_group.inside[0].id
  referenced_security_group_id = aws_security_group.sg[each.key].id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}
resource "aws_vpc_security_group_egress_rule" "to_app" {
  count                        = local.continuous ? 1 : 0
  security_group_id            = aws_security_group.inside[0].id
  referenced_security_group_id = aws_security_group.sg["app"].id
  ip_protocol                  = "tcp"
  from_port                    = 8081
  to_port                      = 8081
}
resource "aws_vpc_security_group_ingress_rule" "from_inside" {
  count                        = local.continuous ? 1 : 0
  security_group_id            = aws_security_group.sg["app"].id
  referenced_security_group_id = aws_security_group.inside[0].id
  ip_protocol                  = "tcp"
  from_port                    = 8081
  to_port                      = 8081
}
resource "aws_lb" "inside" {
  count                      = local.continuous ? 1 : 0
  name                       = "${local.name}-inside"
  internal                   = true
  subnets                    = slice(aws_subnet.zone[*].id, 0, 2)
  security_groups            = [aws_security_group.inside[0].id]
  idle_timeout               = 360
  drop_invalid_header_fields = true
  enable_deletion_protection = true
}
resource "aws_lb_target_group" "inside" {
  for_each    = local.inside
  name        = "${local.name}-inside-${each.key}"
  port        = 8081
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = aws_vpc.this.id
  health_check {
    path    = "/health/ready"
    matcher = "200"
  }
}
resource "aws_lb_listener" "inside" {
  count             = local.continuous ? 1 : 0
  load_balancer_arn = aws_lb.inside[0].arn
  port              = 443
  protocol          = "HTTPS"
  certificate_arn   = var.certificate
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      status_code  = "404"
    }
  }
}
resource "aws_lb_listener_rule" "inside" {
  for_each     = local.inside
  listener_arn = aws_lb_listener.inside[0].arn
  priority     = each.key == "web" ? 20 : 10
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.inside[each.key].arn
  }
  condition {
    host_header { values = [local.host] }
  }
  condition {
    path_pattern { values = [each.key == "web" ? "/*" : "/storage/v1/*"] }
  }
}
resource "aws_route53_zone" "inside" {
  count = local.continuous ? 1 : 0
  name  = local.host
  vpc { vpc_id = aws_vpc.this.id }
}
resource "aws_route53_record" "inside" {
  count   = local.continuous ? 1 : 0
  zone_id = aws_route53_zone.inside[0].zone_id
  name    = local.host
  type    = "A"
  alias {
    name                   = aws_lb.inside[0].dns_name
    zone_id                = aws_lb.inside[0].zone_id
    evaluate_target_health = true
  }
}
module "edge" {
  count        = local.continuous ? 1 : 0
  source       = "../aws-components/readiness/edge"
  listener_arn = aws_lb_listener.https.arn
  web_names    = concat(keys(local.config.web), local.settings.web)
}
resource "aws_lb_listener_rule" "callback" {
  for_each     = local.accepting ? { stripe = { path = "/api/public/payments/webhook", header = "Stripe-Signature", priority = 4 }, nango = { path = "/api/internal/spend-events", header = "X-Nango-Hmac-Sha256", priority = 5 } } : {}
  depends_on   = [module.edge]
  listener_arn = aws_lb_listener.https.arn
  priority     = each.value.priority
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.http["web"].arn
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
