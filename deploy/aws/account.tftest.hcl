# Offline plan tests exercise guard conditions only. No provider calls or applied resources.
mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "093466102726", arn = "arn:aws:sts::093466102726:assumed-role/mk-aws-stg-deploy/offline" }
  }
  mock_data "aws_region" {
    defaults = { region = "eu-west-2" }
  }
  mock_data "aws_availability_zones" {
    defaults = { names = ["eu-west-2a", "eu-west-2b"] }
  }
}
variables {
  approved    = true
  certificate = "arn:aws:acm:eu-west-2:093466102726:certificate/00000000-0000-0000-0000-000000000000"
  alarm_topic = "arn:aws:sns:eu-west-2:093466102726:mk-aws-stg-alerts"
  digests     = { for c in ["web", "gateway", "auth", "rest", "storage", "files", "mail", "connector", "migrate", "tick"] : c => "sha256:${join("", [for i in range(64) : "a"])}" }
}
run "deny_unapproved" {
  command = plan
  variables { approved = false }
  expect_failures = [aws_vpc.this]
}
run "deny_wrong_identity" {
  command = plan
  override_data {
    target = data.aws_caller_identity.current
    values = { arn = "arn:aws:sts::093466102726:assumed-role/other/not-authorised" }
  }
  expect_failures = [aws_vpc.this, aws_ecr_repository.component]
}
run "deny_wrong_account" {
  command = plan
  variables { account = "000000000000" }
  expect_failures = [var.account]
}
run "verify_initial_safety" {
  command = plan
  assert {
    condition     = join(",", module.dispatch.review.queues) == "mk-aws-stg-connector.fifo,mk-aws-stg-mail.fifo" && join(",", module.dispatch.review.failures) == "mk-aws-stg-connector-failed.fifo,mk-aws-stg-mail-failed.fifo" && module.dispatch.review.mappings == 0 && module.dispatch.review.tls == 4 && module.dispatch.review.redrive == 2
    error_message = "The full root must include exactly two secured FIFO pairs and no unverified Lambda connections."
  }
  assert {
    condition     = alltrue([for s in aws_ecs_service.app : s.desired_count == 0]) && alltrue([for j in aws_scheduler_schedule.job : j.state == "DISABLED"]) && !aws_db_instance.db.publicly_accessible && aws_db_instance.db.storage_encrypted && aws_db_instance.db.deletion_protection && aws_s3_bucket_public_access_block.app.block_public_policy
    error_message = "The first provisioning phase must remain isolated and dormant."
  }
}
run "deny_foreign_sts_account" {
  command = plan
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "000000000000", arn = "arn:aws:sts::000000000000:assumed-role/mk-aws-stg-deploy/offline" }
  }
  expect_failures = [aws_vpc.this, aws_ecr_repository.component]
}
run "pilot_defaults" {
  command = plan
  assert {
    condition     = length(aws_scheduler_schedule.clock) == 6 && alltrue([for c in aws_scheduler_schedule.clock : c.state == "DISABLED"]) && length(aws_scheduler_schedule.job) == 5 && aws_scheduler_schedule.job["review"].schedule_expression == "cron(0 9 1,15 * ? *)" && aws_scheduler_schedule.job["retention"].schedule_expression == "cron(17 2 * * ? *)" && aws_db_instance.db.instance_class == "db.t4g.micro"
    error_message = "Pilot clock or UTC schedules drifted."
  }
}
run "pilot_only" {
  command = plan
  variables { pilot_clock = true }
  assert {
    condition     = alltrue([for c in aws_scheduler_schedule.clock : c.state == "ENABLED"]) && alltrue([for j in aws_scheduler_schedule.job : j.state == "DISABLED"])
    error_message = "Activation enabled a producer."
  }
}

run "only_image_repositories" {
  command = plan
  plan_options { target = [aws_ecr_repository.component] }
  variables {
    approved    = false
    certificate = null
    digests     = {}
  }
  assert {
    condition     = length(aws_ecr_repository.component) == 10 && alltrue([for r in aws_ecr_repository.component : r.image_tag_mutability == "IMMUTABLE" && r.image_scanning_configuration[0].scan_on_push && !r.force_delete && one(r.encryption_configuration).encryption_type == "AES256"])
    error_message = "Require ten immutable repositories with image scanning."
  }
}
run "reject_full_plan_without_certificate" {
  command = plan
  variables { certificate = null }
  expect_failures = [aws_lb_listener.https]
}
run "deny_excess_worker_spend" {
  command = plan
  variables {
    pilot_clock   = true
    accepted_jobs = ["mail", "connector", "tick", "review", "retention"]
  }
  assert {
    condition     = local.worker_launches == 20865 && local.pilot_usd > 69.35
    error_message = "31-day worker exposure undercounted."
  }
  expect_failures = [aws_scheduler_schedule_group.stg]
}
run "deny_missing_overnight_callback" {
  command = plan
  variables { accepted_jobs = ["tick"] }
  expect_failures = [aws_scheduler_schedule_group.stg]
}
run "check_dormant_cost" {
  command = plan
  assert {
    condition     = local.worker_launches == 0 && local.pilot_usd == local.standing_usd && local.standing_usd > 0
    error_message = "Dormant services still incur standing costs."
  }
}
run "continuous_ready_for_migration" {
  command = plan
  variables {
    continuous_stage     = "prepare"
    reviewed_monthly_usd = 136
    worker_seconds       = 90
    tester_ipv4          = "192.0.2.2/32"
  }
  assert {
    condition     = alltrue([for s in aws_ecs_service.app : s.desired_count == 0]) && aws_lb.inside[0].internal && length(aws_lb_listener_rule.callback) == 0 && local.config.web.PAYMENTS_ENABLED == "false"
    error_message = "Prepare must stay dormant."
  }
}
run "continuous_sandbox" {
  command = plan
  variables {
    continuous_stage     = "accept"
    reviewed_monthly_usd = 136
    worker_seconds       = 90
    tester_ipv4          = "192.0.2.2/32"
    accepted_jobs        = ["mail", "tick", "connector", "review", "retention"]
  }
  assert {
    condition     = alltrue([for s in aws_ecs_service.app : s.desired_count == 1]) && alltrue([for j in aws_scheduler_schedule.job : j.state == "ENABLED"]) && alltrue([for j in aws_scheduler_schedule.clock : j.state == "DISABLED"]) && local.config.web.PAYMENTS_ENABLED == "true" && local.config.web.STRIPE_ENVIRONMENT == "sandbox" && length(aws_lb_listener_rule.callback) == 2 && length(aws_lb_listener_rule.inside) == 2 && local.reserved <= 150
    error_message = "Require both services, all five jobs, private routes and only sandbox billing."
  }
}
run "continuous_excess_cost" {
  command = plan
  variables {
    continuous_stage     = "serve"
    reviewed_monthly_usd = 140
    tester_ipv4          = "192.0.2.2/32"
  }
  expect_failures = [aws_scheduler_schedule_group.stg]
}
run "continuous_cannot_stop_overnight" {
  command = plan
  variables {
    continuous_stage     = "serve"
    reviewed_monthly_usd = 136
    tester_ipv4          = "192.0.2.2/32"
    pilot_clock          = true
  }
  expect_failures = [aws_scheduler_schedule_group.stg]
}
run "continuous_serve_before_billing" {
  command = plan
  variables {
    continuous_stage     = "serve"
    reviewed_monthly_usd = 136
    tester_ipv4          = "192.0.2.2/32"
  }
  assert {
    condition     = alltrue([for s in aws_ecs_service.app : s.desired_count == 1]) && local.config.web.PAYMENTS_ENABLED == "false" && alltrue([for j in aws_scheduler_schedule.job : j.state == "DISABLED"]) && length(aws_lb_listener_rule.callback) == 0
    error_message = "Verify services before activating workers or billing."
  }
}
