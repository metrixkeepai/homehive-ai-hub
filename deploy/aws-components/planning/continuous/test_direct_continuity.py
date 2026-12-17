"""Synthetic only. No AWS acceptance credit."""
import csv
import hashlib
import io
import unittest

from test_direct_gate import sample
from direct_continuity import CANDIDATE, HOST, PROBES, ROUTES, drills, evaluate, unique

DAY = '2026-12-01'
T = 1796083200


def fixture():
    p = {key: dict(utc=T+3600) for key in PROBES}
    p['dns_replacement'].update(new_task_healthy=True, old_answer_removed=True, rollback_probed=True,
        no_stale_targets=True, new_healthy_utc=T+1, change_utc=T+60, old_ttl_seconds=300,
        old_retired_utc=T+360, failed_https_probes=0)
    p['tls_rotation'].update(chain_verified=True, hostname_verified=True, reload_verified=True,
        rollback_probed=True, old_sha256='a'*64, new_sha256='b'*64, old_expiry=T+9000,
        new_expiry=T+900000, failed_handshakes=0)
    p['private_storage'].update(private_resolution=True, external_direct_denied=True, worker_read_write=True,
        signed_download=True, expired_url_denied=True, unauthorized_sg_denied=True)
    for name, path in ROUTES.items():
        p[name].update(path=path, side_effects=1, sandbox=True, raw_body_preserved=True,
            invalid_signature_denied=True, replayed_event_deduplicated=True, internal_dispatch_denied=True,
            forwarded_headers_sanitized=True)
    p['fifo_retry'].update(producer_connected=True, same_group_ordered=True, batch_partial_retry=True,
        dead_letter_redriven=True, duplicate_after_dedup_window=True, delivery_attempts=3, effects=1)
    p['overnight_delivery'].update(mail_received=True, connector_synced=True, reminder_delivered=True,
        finops_completed=True, scheduled_utc=T+3500, deadline_utc=T+3650, effects=1)
    p['realtime'].update(authorized_event=True, reconnect_resynced=True, revoked_access_denied=True)
    p['tenant_isolation'].update(storage_denied=True, rpc_denied=True, realtime_denied=True)
    return p


class Continuity(unittest.TestCase):
    def test_combined(self):
        rows = sample()
        f = io.StringIO()
        w = csv.DictWriter(f, fieldnames=rows[0])
        w.writeheader()
        w.writerows(rows)
        data = f.getvalue().encode()
        receipt = dict(account='093466102726', region='eu-west-2', host=HOST, size=CANDIDATE,
                       day=DAY, metrics_sha256=hashlib.sha256(data).hexdigest(), probes=fixture())
        self.assertFalse(evaluate(data, receipt)['deploymentAuthorized'])
        self.assertRaises(ValueError, evaluate, data+b' ', receipt)
        self.assertRaises(ValueError, evaluate, data, dict(receipt, host='matrixkeep.com'))

    def test_missing(self):
        for key in PROBES:
            p = fixture()
            del p[key]
            self.assertRaises(ValueError, drills, p, DAY)
        self.assertRaises(ValueError, unique, [('x', True), ('x', False)])

    def test_broken_control(self):
        for name, row in fixture().items():
            for key, value in row.items():
                if value is True:
                    with self.subTest(name=name, key=key):
                        p = fixture()
                        p[name][key] = False
                        self.assertRaises(ValueError, drills, p, DAY)

    def test_drift(self):
        for name, key, bad in [('dns_replacement','old_retired_utc',T+359),
            ('dns_replacement','new_healthy_utc',T+61), ('dns_replacement','failed_https_probes',1),
            ('tls_rotation','new_sha256','a'*64), ('tls_rotation','failed_handshakes',1),
            ('connector_callback','path',ROUTES['stripe_sandbox']), ('stripe_sandbox','side_effects',2),
            ('fifo_retry','delivery_attempts',1), ('fifo_retry','effects',True),
            ('overnight_delivery','deadline_utc',T+3599), ('realtime','utc',T-1)]:
            with self.subTest(name=name, key=key):
                p = fixture()
                p[name][key] = bad
                self.assertRaises(ValueError, drills, p, DAY)
