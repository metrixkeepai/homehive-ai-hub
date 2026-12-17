# Detached sensitivity review only. There are no providers, resources or remote state.
terraform {
  required_version = "= 1.12.2"
}

variable "continuous" {
  type    = bool
  default = false
}

variable "pilot_clock" {
  type    = bool
  default = false
}

variable "scheduled_jobs" {
  type    = set(string)
  default = ["tick", "retention", "review"]
}

variable "fifo_workers" {
  type    = set(string)
  default = ["mail", "connector"]
}

variable "additional_monthly_usd" {
  type    = number
  default = 0
  validation {
    condition     = var.additional_monthly_usd >= 0
    error_message = "Incremental vendor charges must be nonnegative."
  }
}

locals {
  inputs = jsondecode(file("${path.module}/rates.json"))
  costs = {
    for name, size in local.inputs.sizes : name => {
      for load, base in local.inputs.workloads : load => (
        base + var.additional_monthly_usd + local.inputs.hours * (
          (size.web_cpu - 1024) / 1024 * local.inputs.cpu_rate +
          (size.web_mib + size.storage_mib - 3072) / 1024 * local.inputs.gib_rate
        )
      )
    }
  }
}

output "review" {
  value = var.continuous ? {
    for name, costs in local.costs : name => {
      sizing           = local.inputs.sizes[name]
      savings_vs_light = format("%.2f", local.costs.original.light - costs.light)
      approval_granted = false
      health_verified  = false
      workloads = {
        for load, total in costs : load => {
          combined_usd = format("%.2f", total)
          above_cap    = total > 72.57
          delta_usd    = format("%.2f", total - 72.57)
        }
      }
    }
  } : {}
  precondition {
    condition = !var.continuous || (
      !var.pilot_clock &&
      var.scheduled_jobs == toset(["tick", "retention", "review"]) &&
      var.fifo_workers == toset(["mail", "connector"])
    )
    error_message = "Continuous review requires no service clock, UTC tick/retention/review and FIFO-only mail and connector dispatch."
  }
}
