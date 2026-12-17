import unittest
from direct_gate import CANDIDATE, SERVICES, comparison, screen, source_warnings


def sample():
    return [dict(account='093466102726', region='eu-west-2', service=name,
                 size=CANDIDATE, minute_utc=f'2026-12-01T{i//60:02}:{i%60:02}Z',
                 cpu_units='256', memory_mib='1024', cpu_max_pct='75', memory_max_pct='84',
                 tasks_min='1', probe_pass='1', restarts='0', http_5xx='0', oom_kills='0')
            for i in range(1440) for name in SERVICES]


class Direct(unittest.TestCase):
    def test_budget(self):
        self.assertEqual(comparison()['pilot']['monthUSD'], '67.84')
        self.assertEqual(comparison('5')['pilot']['headroomUSD'], '-0.27')
        for invalid in ('-1', 'NaN', 'Infinity'):
            with self.assertRaises(ValueError):
                comparison(invalid)

    def test_warnings(self):
        self.assertEqual(source_warnings('desired_count = 0', 'AWS_QUEUE_MODE="scheduled"'),
                         ['desired_zero', 'scheduled_dispatch'])

    def test_day(self):
        rows = sample()
        self.assertEqual(screen(rows, '2026-12-01')['web'], ['75', '84'])
        for bad in [rows[:-1], rows + rows[:1]]:
            with self.assertRaises(ValueError):
                screen(bad, '2026-12-01')

    def test_reject(self):
        rows = sample()
        for key, value in [('cpu_units', '1024'), ('memory_mib', '512'), ('cpu_max_pct', '90'),
                           ('memory_max_pct', '85'), ('cpu_max_pct', 'NaN'), ('region','us-east-1'),
                           ('tasks_min','0'), ('probe_pass','0'), ('oom_kills','1'),
                           ('http_5xx','1'), ('restarts','1')]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                screen([dict(rows[0], **{key:value})] + rows[1:], '2026-12-01')
