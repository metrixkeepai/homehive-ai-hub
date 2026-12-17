"""Offline Direct Fargate comparison and measurement screen. Never authorizes AWS."""
import argparse
import csv
import json
import re
from datetime import datetime, timedelta
from decimal import Decimal as D
from pathlib import Path

from alternatives import CAP, LOADS, compare

CANDIDATE = 'direct_fargate_1gib_each'
SERVICES = ('web', 'storage')
PROBES = ('dns_replacement', 'tls_rotation', 'private_storage', 'connector_callback',
          'stripe_sandbox', 'fifo_retry', 'overnight_delivery', 'realtime', 'tenant_isolation')


def comparison(extra='0'):
    # Use only the ordinary column. Public exportable ACM certs have no issuance
    # fee per https://aws.amazon.com/certificate-manager/pricing/ (2026-12-17).
    # Additional export API usage, external subscriptions and tax belong in extra.
    costs = {}
    for case in LOADS:
        row, = [r for r in compare(case, extra) if r[1] == CANDIDATE]
        ordinary = D(row[2])
        costs[case] = dict(monthUSD=str(ordinary), headroomUSD=str(CAP - ordinary),
                           sensitivityPlus10USD=format(ordinary * D('1.10'), '.2f'))
    return costs


def source_warnings(tasks, schedule):
    """Recognize specific existing blockers. Absence never proves readiness."""
    checks = {
        'desired_zero': r'desired_count\s*=\s*0\b',
        'alb_present': r'resource\s+"aws_lb"',
        'tester_only': r'source_ip\s*\{\s*values\s*=\s*\[var\.tester_ipv4\]',
        'original_web_size': r'cpu\s*=\s*each.key\s*==\s*"web"\s*\?\s*"1024"',
        'scheduled_dispatch': r'AWS_QUEUE_MODE\s*=\s*"scheduled"',
        'payments_off': r'PAYMENTS_ENABLED\s*=\s*"false"',
        'overnight_hold': r'cannot support unattended API-dependent jobs',
    }
    return sorted(name for name, pattern in checks.items() if re.search(pattern, tasks + '\n' + schedule))


def screen(rows, day):
    """Direct probes replace ALB target metrics. Require one full UTC day."""
    start = datetime.strptime(day, '%Y-%m-%d')
    seen = set()
    peaks = {name: [0, 0] for name in SERVICES}
    for row in rows:
        name = row['service']
        if (name not in SERVICES or row['account'] != '093466102726'
                or row['region'] != 'eu-west-2' or row['size'] != CANDIDATE
                or row['cpu_units'] != '256' or row['memory_mib'] != '1024'):
            raise ValueError('Unexpected task scope or allocation')
        stamp = datetime.strptime(row['minute_utc'], '%Y-%m-%dT%H:%MZ')
        if (name, stamp) in seen or not start <= stamp < start + timedelta(days=1):
            raise ValueError('Duplicate minute or wrong UTC day')
        seen.add((name, stamp))
        for index, (key, limit) in enumerate([('cpu_max_pct', 90), ('memory_max_pct', 85)]):
            value = D(row[key])
            if not value.is_finite() or not 0 <= value < limit:
                raise ValueError('Invalid or excessive resource use')
            peaks[name][index] = max(peaks[name][index], value)
        if (row['probe_pass'] != '1' or row['tasks_min'] != '1' or
                any(row[k] != '0' for k in ('restarts', 'http_5xx', 'oom_kills'))):
            raise ValueError('Availability or task failure')
    if len(seen) != 2880:
        raise ValueError('Missing service minutes')
    return {name: list(map(str, peak)) for name, peak in peaks.items()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--extra', default='0', help='unmodelled monthly USD')
    parser.add_argument('--measurements', nargs=2, metavar=('CSV', 'UTC_DAY'))
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[3] / 'aws'
    findings = source_warnings((root / 'tasks.tf').read_text(), (root / 'schedule.tf').read_text())
    report = dict(sourceWarnings=findings, projectedUSD=comparison(args.extra),
                  liveEvidenceStillRequired=PROBES, peakCpuMemoryPct=None,
                  planGenerated=False, releaseApproved=False)
    if args.measurements:
        path, day = args.measurements
        with open(path, newline='') as source:
            report['peakCpuMemoryPct'] = screen(csv.DictReader(source), day)
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
