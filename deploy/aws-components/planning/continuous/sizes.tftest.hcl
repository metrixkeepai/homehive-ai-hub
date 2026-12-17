run "inactive" {
  command = plan
  assert {
    condition     = length(output.review) == 0
    error_message = "Continuous mode must be opt-in."
  }
}

run "sensitivity" {
  command = plan
  variables {
    continuous = true
  }
  assert {
    condition = (
      output.review.original.workloads.light.combined_usd == "117.13" &&
      output.review.half_cpu.savings_vs_light == "17.32" &&
      output.review.half_cpu.workloads.pilot.combined_usd == "106.56" &&
      output.review.floor.workloads.light.combined_usd == "83.55" &&
      alltrue([for v in output.review : v.workloads.light.above_cap && !v.approval_granted && !v.health_verified])
    )
    error_message = "Review prices and gates against continuous_cost.py."
  }
}

run "conflicting_clock" {
  command = plan
  variables {
    continuous  = true
    pilot_clock = true
  }
  expect_failures = [output.review]
}

run "duplicate_dispatch" {
  command = plan
  variables {
    continuous     = true
    scheduled_jobs = ["tick", "retention", "review", "mail"]
  }
  expect_failures = [output.review]
}

run "missing_connector" {
  command = plan
  variables {
    continuous   = true
    fifo_workers = ["mail"]
  }
  expect_failures = [output.review]
}
