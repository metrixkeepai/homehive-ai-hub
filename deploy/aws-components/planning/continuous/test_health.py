import unittest
from check_health import inspect


def sample():
    return [dict(account='093466102726', region='eu-west-2', service=service,
                 size='half_cpu', minute_utc=f'2026-12-01T{i//60:02}:{i%60:02}Z',
                 cpu_max_pct='45', memory_max_pct='70', healthy_targets_min='1',
                 restarts='0', http_5xx='0')
            for service in ['web', 'storage'] for i in range(1440)]


class Health(unittest.TestCase):
    def test_fixture_not_approval(self):
        self.assertFalse(inspect(sample(), '2026-12-01', 'half_cpu')['releaseApproved'])

    def test_gaps_and_duplicates(self):
        rows = sample()
        for bad in (rows[:-1], rows + rows[:1]):
            with self.assertRaises(ValueError):
                inspect(bad, '2026-12-01', 'half_cpu')

    def test_bad_values(self):
        for key, value in [('cpu_max_pct', 'nan'), ('memory_max_pct', '89'),
                           ('healthy_targets_min', '0'), ('account', '1'),
                           ('restarts', '1'), ('http_5xx', '1')]:
            rows = sample()
            rows[0][key] = value
            with self.assertRaises(ValueError):
                inspect(rows, '2026-12-01', 'half_cpu')
