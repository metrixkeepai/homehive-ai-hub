# Fixed 31-day stress case. The backup stop is 320 minutes after scheduled startup.
# Quoted pilot rates, not a guarantee. Excludes tax, credits and the separate AI allowance.
locals {
  monthly_launches = { mail = 8928, connector = 8928, tick = 2976, retention = 31, review = 2 }
  worker_launches  = sum(concat([0], [for k in var.accepted_jobs : lookup(local.monthly_launches, k, 0)]))
  worker_hour      = 0.04656 / 4 + 0.00511 + 0.005
  web_hour         = 0.04656 + 2 * 0.00511 + 0.005
  standing_usd     = 744 * (0.018 + 0.02646 + 0.0084 * 0.04 + 0.010) + 0.133 * 20 + 0.2 + 2 + 4 + 1.8 + 0.4 + 0.8 + 1
  pilot_usd        = local.standing_usd + (var.pilot_clock ? 31 * 320 / 60 * (local.web_hour + local.worker_hour) : 0) + local.worker_launches * local.worker_hour / 60
}
