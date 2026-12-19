locals {
  timers = { mail = "cron(0/5 * * * ? *)", connector = "cron(0/5 * * * ? *)", tick = "cron(0/15 * * * ? *)" }
}
resource "aws_scheduler_schedule_group" "stg" {
  name = local.name
  lifecycle {
    precondition {
      condition     = local.continuous ? (var.reviewed_monthly_usd >= local.forecast && local.reserved <= 150 && !var.pilot_clock && var.tester_ipv4 != "192.0.2.1/32") : local.pilot_usd <= 69.35
      error_message = "31-day estimate exceeds the approved AWS pilot. Keep producers disabled pending revised pricing or separate approval."
    }
    precondition {
      condition     = local.continuous ? (local.accepting ? length(var.accepted_jobs) == 5 : length(var.accepted_jobs) == 0) : length(setintersection(var.accepted_jobs, toset(["tick", "connector", "review"]))) == 0
      error_message = "Current ingress and pilot hours cannot support unattended API-dependent jobs. Verify internal routing and overnight coverage first."
    }
  }
}
resource "aws_iam_role" "timer" {
  permissions_boundary = "arn:aws:iam::093466102726:policy/mk-aws-stg-timer-boundary"
  for_each             = local.timers
  name                 = "${local.name}-timer-${each.key}"
  assume_role_policy   = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "scheduler.amazonaws.com" }, Condition = { StringEquals = { "aws:SourceAccount" = var.account, "aws:SourceArn" = aws_scheduler_schedule_group.stg.arn } } }] })
}
resource "aws_iam_role_policy" "timer" {
  for_each = local.timers
  role     = aws_iam_role.timer[each.key].id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = "ecs:RunTask", Resource = aws_ecs_task_definition.task[each.key].arn, Condition = { ArnEquals = { "ecs:cluster" = aws_ecs_cluster.app.arn } } },
    { Effect = "Allow", Action = "iam:PassRole", Resource = [aws_iam_role.execution[each.key].arn, aws_iam_role.task[each.key].arn], Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } } }
  ] })
}
resource "aws_scheduler_schedule" "job" {
  for_each                     = merge(local.timers, { retention = "cron(17 2 * * ? *)", review = "cron(0 9 1,15 * ? *)" })
  name                         = "${local.name}-${each.key}"
  group_name                   = aws_scheduler_schedule_group.stg.name
  schedule_expression          = each.value
  schedule_expression_timezone = "UTC"
  state                        = contains(var.accepted_jobs, each.key) ? "ENABLED" : "DISABLED"
  flexible_time_window { mode = "OFF" }
  target {
    arn      = aws_ecs_cluster.app.arn
    role_arn = aws_iam_role.timer[lookup(local.reuse, each.key, each.key)].arn
    input    = lookup(local.overrides, each.key, null)
    ecs_parameters {
      task_definition_arn = aws_ecs_task_definition.task[lookup(local.reuse, each.key, each.key)].arn
      launch_type         = "FARGATE"
      network_configuration {
        assign_public_ip = true
        subnets          = slice(aws_subnet.zone[*].id, 0, 2)
        security_groups  = [aws_security_group.sg[each.key == "mail" ? "mail" : "jobs"].id]
      }
    }
    retry_policy { maximum_retry_attempts = 0 }
  }
  depends_on = [aws_iam_role_policy.timer]
}
resource "aws_cloudwatch_metric_alarm" "errors" {
  alarm_name          = "${local.name}-target-5xx"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 1
  metric_name         = "HTTPCode_Target_5XX_Count"
  namespace           = "AWS/ApplicationELB"
  statistic           = "Sum"
  period              = 300
  threshold           = 3
  treat_missing_data  = "notBreaching"
  dimensions          = { LoadBalancer = aws_lb.app.arn_suffix }
  alarm_actions       = [var.alarm_topic]
}
variable "pilot_clock" {
  type    = bool
  default = false
}
variable "accepted_jobs" {
  type    = set(string)
  default = []
  validation {
    condition     = length(setsubtract(var.accepted_jobs, ["retention", "review", "tick", "mail", "connector"])) == 0
    error_message = "Unknown producer."
  }
}
locals {
  reuse = { retention = "tick", review = "connector" }
  overrides = {
    retention = jsonencode({ containerOverrides = [{ name = "tick", command = ["node", "scripts/tick.mjs", "retention"] }] })
    review    = jsonencode({ containerOverrides = [{ name = "connector", command = ["node", "connector-worker.mjs", "--review"] }] })
  }
  windows = {
    start    = { cron = "cron(50 7 * * ? *)", count = 1 }
    stop     = { cron = "cron(0 13 * * ? *)", count = 0 }
    backstop = { cron = "cron(10 13 * * ? *)", count = 0 }
  }
  clocks = { for pair in setproduct(["web", "storage"], keys(local.windows)) : join("-", pair) => { service = pair[0], window = local.windows[pair[1]] } }
}
resource "aws_iam_role" "clock" {
  name                 = "${local.name}-timer-clock"
  permissions_boundary = "arn:aws:iam::093466102726:policy/mk-aws-stg-timer-boundary"
  assume_role_policy   = aws_iam_role.timer["tick"].assume_role_policy
}
resource "aws_iam_role_policy" "clock" {
  role   = aws_iam_role.clock.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "ecs:UpdateService", Resource = [for s in aws_ecs_service.app : s.id] }] })
}
resource "aws_scheduler_schedule" "clock" {
  for_each                     = local.clocks
  name                         = "${local.name}-${each.key}"
  group_name                   = aws_scheduler_schedule_group.stg.name
  schedule_expression          = each.value.window.cron
  schedule_expression_timezone = "UTC"
  state                        = var.pilot_clock ? "ENABLED" : "DISABLED"
  flexible_time_window { mode = "OFF" }
  target {
    arn      = "arn:aws:scheduler:::aws-sdk:ecs:updateService"
    role_arn = aws_iam_role.clock.arn
    input    = jsonencode({ Cluster = aws_ecs_cluster.app.name, Service = aws_ecs_service.app[each.value.service].name, DesiredCount = each.value.window.count })
    retry_policy {
      maximum_event_age_in_seconds = 300
      maximum_retry_attempts       = 2
    }
  }
  depends_on = [aws_iam_role_policy.clock]
}
