"""Screen a 24-hour UTC minute export without accessing AWS or approving deployment."""
import csv
import math
import sys
from datetime import datetime, timedelta, timezone

FIELDS = ('cpu_max_pct', 'memory_max_pct', 'healthy_targets_min', 'restarts', 'http_5xx')


def inspect(rows, day, candidate):
    if candidate not in {'original', 'half_cpu', 'half_both', 'floor'}:
        raise ValueError('Unknown size')
    start = datetime.strptime(day, '%Y-%m-%d').replace(tzinfo=timezone.utc)
    seen = set()
    peak = {'storage': [0, 0], 'web': [0, 0]}
    for row in rows:
        task = row['service']
        if (task not in peak or row['size'] != candidate or
                row['account'] != '093466102726' or row['region'] != 'eu-west-2'):
            raise ValueError('Wrong test scope')
        stamp = datetime.strptime(row['minute_utc'], '%Y-%m-%dT%H:%MZ').replace(tzinfo=timezone.utc)
        key = (task, stamp)
        if key in seen or not start <= stamp < start + timedelta(days=1):
            raise ValueError('Duplicate or out-of-range minute')
        seen.add(key)
        cpu, mem, targets, restarts, errors = [float(row[k]) for k in FIELDS]
        if not all(math.isfinite(x) and x >= 0 for x in (cpu, mem, targets, restarts, errors)):
            raise ValueError('Invalid measurements')
        if targets < 1 or restarts or errors or cpu >= 90 or mem >= 85:
            raise ValueError(f'Review {task} at {stamp.isoformat()}')
        peak[task] = [max(peak[task][0], cpu), max(peak[task][1], mem)]
    if len(seen) != 2880:
        raise ValueError('Incomplete telemetry')
    return {'peakCpuAndMemoryPercent': peak, 'releaseApproved': False}


if __name__ == '__main__':
    with open(sys.argv[1], newline='') as source:
        print(inspect(csv.DictReader(source), sys.argv[2], sys.argv[3]))
