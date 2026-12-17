"""31-day cost sensitivities only. No AWS requests or permission changes."""
from decimal import Decimal as D
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from continuous_cost import AI, CAP, CPU, GB, IP, LOADS, estimate


def compare(load, extra='0'):
    # Reuse the identical DB, queues, backups, workers, telemetry, SMTP, AI
    # and application usage estimates for every comparison.
    extra = D(extra)
    if not extra.is_finite() or extra < 0:
        raise ValueError('Use a nonnegative increment')
    parts = {k: D(v) for k, v in estimate(load)['awsBreakdown'].items()}
    baseline = sum(parts.values()) + AI + extra
    lb = parts['load_balancer'] + parts['two_lb_ips']
    services = parts['web_compute'] + parts['storage_compute'] + parts['two_service_ips']
    hours = D(744)
    shared = baseline - lb - services
    floor = hours * (CPU / 2 + GB + IP * 2)
    small = hours * (CPU / 2 + GB * 2 + IP * 2)
    # Direct ingress allowances include additional monitoring and automation,
    # retrieval of TLS key material and service discovery for separate tasks.
    direct = D('1.50')
    # EC2 host replaces only service tasks. Burst workers remain on Fargate.
    host = hours * (D('.0425') + IP) + 30 * D('.0928')
    cases = {
        'current_sizes': (baseline, False),
        'fargate_floor_with_alb': (shared + lb + floor, False),
        'direct_fargate_1gib_each': (shared + small + direct, True),
        'direct_fargate_floor': (shared + floor + direct, True),
        'direct_t3a_medium': (shared + host + direct, True),
    }
    for name, (regular, export) in cases.items():
        issue = regular  # ACM public exportable issuance free. Add excess API usage in extra.
        yield (load, name, format(regular, '.2f'), format(issue, '.2f'),
               str(CAP - issue) if abs(CAP - issue) < D('.02') else format(CAP - issue, '.2f'), format(issue * D('1.10'), '.2f'))


if __name__ == '__main__':
    import csv
    output = csv.writer(sys.stdout)
    output.writerow(['load', 'scenario', 'ordinaryUSD', 'issueMonthUSD',
                     'issueHeadroomUSD', 'issueWithReserveUSD'])
    for load in LOADS:
        output.writerows(compare(load, sys.argv[1] if len(sys.argv) > 1 else '0'))
