mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "093466102726" }
  }
  mock_data "aws_region" {
    defaults = { region = "eu-west-2" }
  }
}
variables {
  runtime = {
    sha256         = "6be640e9049e85d06a260accdab2d150cfb48f00f5f0200d973f0a3208f16002"
    subnets        = ["subnet-00000000000000001", "subnet-00000000000000002"]
    mail_sg        = "sg-00000000000000001"
    connector_sg   = "sg-00000000000000002"
    mail_task      = "arn:aws:ecs:eu-west-2:093466102726:task-definition/mk-aws-stg-mail:1"
    connector_task = "arn:aws:ecs:eu-west-2:093466102726:task-definition/mk-aws-stg-connector:1"
  }
}
run "pinned_dormant_dispatcher" {
  command = plan
  assert {
    condition     = length(aws_lambda_alias.dispatch) == 1 && length(aws_lambda_event_source_mapping.dispatch) == 2 && alltrue([for m in aws_lambda_event_source_mapping.dispatch : !m.enabled]) && aws_lambda_function.dispatch["live"].environment[0].variables["DISPATCH_APPROVED"] == "false"
    error_message = "Managed dispatcher and both FIFO triggers must remain inactive."
  }
}
run "reject_modified_package" {
  command = plan
  variables {
    runtime = {
      sha256         = "0000000000000000000000000000000000000000000000000000000000000000"
      subnets        = ["subnet-00000000000000001", "subnet-00000000000000002"]
      mail_sg        = "sg-00000000000000001"
      connector_sg   = "sg-00000000000000002"
      mail_task      = "arn:aws:ecs:eu-west-2:093466102726:task-definition/mk-aws-stg-mail:1"
      connector_task = "arn:aws:ecs:eu-west-2:093466102726:task-definition/mk-aws-stg-connector:1"
    }
  }
  expect_failures = [aws_lambda_function.dispatch["live"]]
}
run "reject_foreign_task" {
  command = plan
  variables {
    runtime = {
      sha256         = "6be640e9049e85d06a260accdab2d150cfb48f00f5f0200d973f0a3208f16002"
      subnets        = ["subnet-00000000000000001", "subnet-00000000000000002"]
      mail_sg        = "sg-00000000000000001"
      connector_sg   = "sg-00000000000000002"
      mail_task      = "arn:aws:ecs:eu-west-2:000000000000:task-definition/mk-aws-stg-mail:1"
      connector_task = "arn:aws:ecs:eu-west-2:093466102726:task-definition/mk-aws-stg-connector:1"
    }
  }
  expect_failures = [var.runtime]
}
