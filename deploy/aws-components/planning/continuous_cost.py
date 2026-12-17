"""USD sensitivity analysis only. Never calls AWS, changes a schedule or authorizes spend."""
import json
from decimal import Decimal as D
from typing import NamedTuple

CAP = D('72.57')
AWS_CAP = D('69.35')
AI = D('3.22')
IP = D('.005')
CPU = D('.04656')
GB = D('.00511')
SMALL = CPU / 4 + GB
WEB = CPU + GB * 2


class Load(NamedTuple):
    mail_daily: int
    connector_daily: int
    seconds: int
    lcu: str
    object_gb: int
    ecr_gb: int
    logs_gb: int
    internet_gb: int
    cross_az_gb_sides: int
    messages: int
    fifo_requests: int
    backup_extra_gb: int


# Counts include retries. The full case uses all 5-minute worker slots instead of
# adding a second schedule on top of queue dispatch. All include every feature.
LOADS = {
    'light': Load(1, 1, 60, '.04', 5, 5, 1, 1, 5, 100, 600000, 0),
    'pilot': Load(24, 48, 90, '.10', 20, 10, 4, 10, 20, 1000, 1200000, 5),
    'full': Load(288, 288, 180, '.50', 50, 20, 10, 50, 80, 5000, 2000000, 20),
}


def estimate(name, days=31, extra_monthly='0'):
    if type(days) is not int or days not in range(28, 32):
        raise ValueError('Use a complete 28 to 31 day month')
    extra = D(extra_monthly)
    if not extra.is_finite() or extra < 0:
        raise ValueError('Use nonnegative incremental charges')
    m = LOADS[name]
    hours = days * 24
    tick = 97 * days + 2   # every 15 min, daily retention, twice monthly review
    mail = m.mail_daily * days
    connector = m.connector_daily * days
    launches = tick + mail + connector
    worker_cost = (SMALL + IP) * max(60, m.seconds) / 3600
    # Count each key as a separate Secrets Manager API read at startup.
    secret_calls = 2 * (15 + 6 + 2 + 4) + (tick - 2) + 6 * mail + 8 * (connector + 2)
    costs = {
        'web_compute': WEB * hours,
        'storage_compute': SMALL * hours,
        'two_service_ips': 2 * IP * hours,
        'load_balancer': (D('.02646') + D(m.lcu) * D('.0084')) * hours,
        'two_lb_ips': 2 * IP * hours,
        'rds_single_az': D('.018') * hours,
        'rds_gp3': D('.133') * 20,
        'backup_overage': D('.10') * m.backup_extra_gb,
        'tick_retention_review': tick * worker_cost,
        'mail_tasks': mail * worker_cost,
        'connector_tasks': connector * worker_cost,
        'fifo_including_polling': D('.55') * m.fifo_requests / 1000000,
        'dispatcher_scheduler_allowance': D('.20'),
        's3_including_versions': D('.025') * m.object_gb,
        's3_requests_allowance': D('.20'),
        'ecr': D('.10') * m.ecr_gb,
        'logs_with_retention': D('.60') * m.logs_gb,
        'alerts_metrics_allowance': D('1.00'),
        'secrets': 9 * D('.40') + secret_calls * D('.05') / 10000,
        'dns_allowance': D('.50'),
        'transfer': m.internet_gb * D('.09') + m.cross_az_gb_sides * D('.01'),
        'mail_delivery_proxy': D('.10') * m.messages / 1000,
    }
    aws = sum(costs.values())
    combined = aws + AI + extra
    money = lambda n: format(n, '.2f')
    return dict(case=name, days=days, assumptions=m._asdict(), workerLaunches=launches,
                awsBreakdown={k: format(v, '.5f') for k, v in costs.items()},
                aws=money(aws), ai=money(AI), extra=money(extra),
                combined=money(combined), overCap=money(combined-CAP),
                withTenPercentReserve=money(combined*D('1.10')),
                exceedsBudget=combined > CAP or aws > AWS_CAP,
                approvalGranted=False, liveBillingVerified=False)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--days', type=int, default=31)
    parser.add_argument('--extra-monthly', default='0',
                        help='Incremental vendor subscriptions, extra AI or other USD')
    args = parser.parse_args()
    print(json.dumps([estimate(n, args.days, args.extra_monthly) for n in LOADS], indent=2))
