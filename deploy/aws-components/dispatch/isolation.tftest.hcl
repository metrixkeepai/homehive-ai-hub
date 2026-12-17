mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "093466102726" }
  }
  mock_data "aws_region" {
    defaults = { region = "eu-west-2" }
  }
}
run "idle_by_default" {
  command = plan
  assert {
    condition     = length(aws_lambda_event_source_mapping.dispatch) == 0
    error_message = "Missing dispatcher must not create mappings."
  }
}
run "verified_alias_dormant" {
  command = plan
  variables {
    dispatch_alias = "arn:aws:lambda:eu-west-2:093466102726:function:mk-aws-stg-dispatch:live"
  }
  assert {
    condition     = length(aws_sqs_queue.wake) == 2 && alltrue([for k, q in aws_sqs_queue.wake : q.fifo_queue && q.sqs_managed_sse_enabled && q.name == "mk-aws-stg-${k}.fifo" && !q.content_based_deduplication])
    error_message = "Dispatcher envelope or encryption changed."
  }
  assert {
    condition     = length(aws_sqs_queue.failed) == 2 && length(aws_lambda_event_source_mapping.dispatch) == 2 && alltrue([for m in aws_lambda_event_source_mapping.dispatch : !m.enabled && m.batch_size == 10 && contains(m.function_response_types, "ReportBatchItemFailures")])
    error_message = "No active mapping before approval."
  }
}
run "reject_wrong_account" {
  command = plan
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "000000000000" }
  }
  expect_failures = [aws_sqs_queue.failed["mail"], aws_sqs_queue.failed["connector"]]
}
run "reject_wrong_region" {
  command = plan
  override_data {
    target = data.aws_region.current
    values = { region = "us-east-1" }
  }
  expect_failures = [aws_sqs_queue.failed["mail"], aws_sqs_queue.failed["connector"]]
}

run "deny_foreign_alias" {
  command = plan
  variables {
    dispatch_alias = "arn:aws:lambda:eu-west-2:000000000000:function:mk-aws-stg-dispatch:live"
  }
  expect_failures = [var.dispatch_alias]
}
