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

locals {
  workers = toset(["mail", "connector"])
  prefix  = "mk-aws-stg"
}

resource "aws_sqs_queue" "failed" {
  for_each                  = local.workers
  name                      = "${local.prefix}-${each.key}-failed.fifo"
  fifo_queue                = true
  sqs_managed_sse_enabled   = true
  message_retention_seconds = 1209600
  lifecycle {
    prevent_destroy = true
    precondition {
      condition     = data.aws_caller_identity.current.account_id == "093466102726" && data.aws_region.current.region == "eu-west-2"
      error_message = "MatrixKeep staging in London only."
    }
  }
}

resource "aws_sqs_queue" "wake" {
  for_each                    = local.workers
  name                        = "${local.prefix}-${each.key}.fifo"
  fifo_queue                  = true
  content_based_deduplication = false
  sqs_managed_sse_enabled     = true
  visibility_timeout_seconds  = 180
  message_retention_seconds   = 3600
  receive_wait_time_seconds   = 20
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.failed[each.key].arn
    maxReceiveCount     = 5
  })
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_sqs_queue_redrive_allow_policy" "source" {
  for_each  = aws_sqs_queue.failed
  queue_url = each.value.id
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.wake[each.key].arn]
  })
}

resource "aws_sqs_queue_policy" "tls" {
  for_each  = merge(aws_sqs_queue.wake, { for k, q in aws_sqs_queue.failed : "failed-${k}" => q })
  queue_url = each.value.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Deny"
      Principal = "*"
      Action    = "sqs:*"
      Resource  = each.value.arn
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}

# Independent review only. No grants, producers or activation.
resource "aws_lambda_event_source_mapping" "dispatch" {
  for_each                = aws_sqs_queue.wake
  event_source_arn        = each.value.arn
  function_name           = "arn:aws:lambda:eu-west-2:093466102726:function:mk-aws-stg-dispatch:live"
  batch_size              = 10
  enabled                 = false
  function_response_types = ["ReportBatchItemFailures"]
  depends_on              = [aws_sqs_queue_policy.tls, aws_sqs_queue_redrive_allow_policy.source]
}
