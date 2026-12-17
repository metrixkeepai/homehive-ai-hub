"""Offline checks for redacted direct-ingress drill receipts. No credential or AWS access."""
import csv
import hashlib
import io
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

from direct_gate import CANDIDATE, PROBES, screen

HOST = 'aws-staging.matrixkeep.com'
ROUTES = {'connector_callback': '/api/internal/spend-events',
          'stripe_sandbox': '/api/public/payments/webhook'}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def number(data, key, minimum=0):
    value = data[key]
    require(type(value) is int and value >= minimum, key)
    return value


def checks(event, *keys):
    for key in keys:
        require(event[key] is True, key)


def unique(pairs):
    d = dict(pairs)
    require(len(d) == len(pairs), 'duplicate JSON keys')
    return d


def drills(probes, day):
    require(set(probes) == set(PROBES), 'probe coverage')
    midnight = int(datetime.strptime(day, '%Y-%m-%d').replace(tzinfo=timezone.utc).timestamp())
    for event in probes.values():
        require(midnight <= number(event, 'utc') < midnight + 86400, 'probe day')
    d = probes['dns_replacement']
    checks(d, 'new_task_healthy', 'old_answer_removed', 'rollback_probed', 'no_stale_targets')
    require(midnight <= number(d, 'new_healthy_utc') <= number(d, 'change_utc')
            and d['change_utc'] + number(d, 'old_ttl_seconds', 1)
            <= number(d, 'old_retired_utc') <= d['utc'], 'DNS overlap')
    require(number(d, 'failed_https_probes') == 0, 'DNS cutover outage')
    t = probes['tls_rotation']
    checks(t, 'chain_verified', 'hostname_verified', 'reload_verified', 'rollback_probed')
    for key in ('old_sha256', 'new_sha256'):
        require(re.fullmatch('[a-f0-9]{64}', t[key]), 'certificate fingerprint')
    require(t['old_sha256'] != t['new_sha256'] and t['utc'] < number(t, 'old_expiry')
            < number(t, 'new_expiry') and number(t, 'failed_handshakes') == 0, 'TLS rotation')
    checks(probes['private_storage'], 'private_resolution', 'external_direct_denied',
           'worker_read_write', 'signed_download', 'expired_url_denied', 'unauthorized_sg_denied')
    for name, path in ROUTES.items():
        c = probes[name]
        require(c['path'] == path and number(c, 'side_effects') == 1, 'callback routing or replay')
        checks(c, 'sandbox', 'raw_body_preserved', 'invalid_signature_denied',
               'replayed_event_deduplicated', 'internal_dispatch_denied', 'forwarded_headers_sanitized')
    q = probes['fifo_retry']
    checks(q, 'producer_connected', 'same_group_ordered', 'batch_partial_retry',
           'dead_letter_redriven', 'duplicate_after_dedup_window')
    require(number(q, 'delivery_attempts', 2) > number(q, 'effects') == 1, 'retry side effects')
    o = probes['overnight_delivery']
    require(0 <= o['utc'] - midnight < 21600 and number(o, 'scheduled_utc') <= o['utc']
            <= number(o, 'deadline_utc') and number(o, 'effects') == 1, 'overnight delivery')
    checks(o, 'mail_received', 'connector_synced', 'reminder_delivered', 'finops_completed')
    checks(probes['realtime'], 'authorized_event', 'reconnect_resynced', 'revoked_access_denied')
    checks(probes['tenant_isolation'], 'storage_denied', 'rpc_denied', 'realtime_denied')


def evaluate(csv_bytes, receipt):
    require((receipt['account'], receipt['region'], receipt['host'], receipt['size']) ==
            ('093466102726', 'eu-west-2', HOST, CANDIDATE), 'wrong target')
    require(receipt['metrics_sha256'] == hashlib.sha256(csv_bytes).hexdigest(), 'metrics digest')
    peaks = screen(csv.DictReader(io.StringIO(csv_bytes.decode())), receipt['day'])
    drills(receipt['probes'], receipt['day'])
    return dict(peakCpuMemoryPct=peaks, offlineConsistency=True,
                liveEvidenceAuthenticated=False, deploymentAuthorized=False)


if __name__ == '__main__':
    metrics, summary = sys.argv[1:]
    print(json.dumps(evaluate(Path(metrics).read_bytes(),
                              json.loads(Path(summary).read_bytes(), object_pairs_hook=unique))))
