# Review-only staging module. The root leaves runtime unset until an approved
# plan includes the new boundary, role, Lambda package and mapping inventory.
variable "runtime" {
  type = object({
    sha256         = string
    subnets        = list(string)
    mail_sg        = string
    connector_sg   = string
    mail_task      = string
    connector_task = string
  })
  default = null
  validation {
    condition = var.runtime == null ? true : (
      can(regex("^[0-9a-f]{64}$", var.runtime.sha256)) &&
      length(var.runtime.subnets) == 2 && length(distinct(var.runtime.subnets)) == 2 &&
      alltrue([for id in var.runtime.subnets : can(regex("^subnet-[a-f0-9]{17}$", id))]) &&
      var.runtime.mail_sg != var.runtime.connector_sg &&
      alltrue([for id in [var.runtime.mail_sg, var.runtime.connector_sg] : can(regex("^sg-[a-f0-9]{17}$", id))]) &&
      can(regex("^arn:aws:ecs:eu-west-2:093466102726:task-definition/mk-aws-stg-mail:[1-9][0-9]*$", var.runtime.mail_task)) &&
      can(regex("^arn:aws:ecs:eu-west-2:093466102726:task-definition/mk-aws-stg-connector:[1-9][0-9]*$", var.runtime.connector_task))
    )
    error_message = "Require pinned staging worker revisions, package checksum and isolated networking."
  }
}

locals {
  dispatcher = var.runtime == null ? {} : { live = var.runtime }
  archive    = "${path.module}/dispatcher.zip"
  function   = "${local.prefix}-dispatch"
}

resource "aws_cloudwatch_log_group" "dispatch" {
  for_each          = local.dispatcher
  name              = "/aws/lambda/${local.function}"
  retention_in_days = 7
  lifecycle {
    precondition {
      condition     = var.dispatch_alias == null && data.aws_caller_identity.current.account_id == "093466102726" && data.aws_region.current.region == "eu-west-2"
      error_message = "Require a unique managed dispatcher in the approved staging account."
    }
  }
}

resource "aws_iam_policy" "ceiling" {
  for_each = local.dispatcher
  name     = "${local.function}-boundary"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
        Resource = [for q in aws_sqs_queue.wake : q.arn]
      },
      {
        Effect    = "Allow"
        Action    = ["ecs:RunTask"]
        Resource  = [each.value.mail_task, each.value.connector_task]
        Condition = { ArnEquals = { "ecs:cluster" = "arn:aws:ecs:eu-west-2:093466102726:cluster/mk-aws-stg" } }
      },
      {
        Effect    = "Allow"
        Action    = ["iam:PassRole"]
        Resource  = [for suffix in ["task-mail", "exec-mail", "task-connector", "exec-connector"] : "arn:aws:iam::093466102726:role/${local.prefix}-${suffix}"]
        Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } }
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.dispatch[each.key].arn}:*"
      }
    ]
  })
}

resource "aws_iam_role" "dispatch" {
  for_each             = local.dispatcher
  name                 = local.function
  permissions_boundary = aws_iam_policy.ceiling[each.key].arn
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "lambda.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy" "dispatch" {
  for_each = local.dispatcher
  name     = local.function
  role     = aws_iam_role.dispatch[each.key].id
  policy   = aws_iam_policy.ceiling[each.key].policy
}

resource "aws_lambda_function" "dispatch" {
  for_each         = local.dispatcher
  function_name    = local.function
  filename         = local.archive
  source_code_hash = try(filebase64sha256(local.archive), null)
  runtime          = "python3.13"
  handler          = "queue_dispatch.handler"
  architectures    = ["x86_64"]
  timeout          = 30
  memory_size      = 128
  publish          = true
  role             = aws_iam_role.dispatch[each.key].arn
  depends_on       = [aws_iam_role_policy.dispatch]
  environment {
    variables = {
      PUBLIC_SUBNETS     = join(",", each.value.subnets)
      MAIL_SG            = each.value.mail_sg
      CONNECTOR_SG       = each.value.connector_sg
      MAIL_TASK          = each.value.mail_task
      CONNECTOR_TASK     = each.value.connector_task
      DISPATCH_APPROVED  = "false"
      INTERNAL_API_READY = "false"
    }
  }
  lifecycle {
    precondition {
      condition     = try(filesha256(local.archive), "") == each.value.sha256
      error_message = "Dispatcher ZIP must match the approved SHA-256."
    }
  }
}

resource "aws_lambda_alias" "dispatch" {
  for_each         = local.dispatcher
  name             = each.key
  function_name    = aws_lambda_function.dispatch[each.key].function_name
  function_version = aws_lambda_function.dispatch[each.key].version
}
