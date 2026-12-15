locals {
  timers = { mail = "cron(0/5 * * * ? *)", connector = "rate(5 minutes)", tick = "rate(15 minutes)" }
}
resource "aws_scheduler_schedule_group" "stg" { name = local.name }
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
  for_each                     = local.timers
  name                         = "${local.name}-${each.key}"
  group_name                   = aws_scheduler_schedule_group.stg.name
  schedule_expression          = each.value
  schedule_expression_timezone = "UTC"
  state                        = "DISABLED"
  flexible_time_window { mode = "OFF" }
  target {
    arn      = aws_ecs_cluster.app.arn
    role_arn = aws_iam_role.timer[each.key].arn
    ecs_parameters {
      task_definition_arn = aws_ecs_task_definition.task[each.key].arn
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
