import unittest
from decimal import Decimal
from continuous_cost import LOADS, estimate


class TestContinuousCost(unittest.TestCase):
    def test_all_months_over(self):
        for days in range(28, 32):
            rows = [estimate(key, days) for key in LOADS]
            totals = [Decimal(row['combined']) for row in rows]
            self.assertEqual(sorted(set(totals)), totals)
            for row in rows:
                self.assertTrue(row['exceedsBudget'])
                self.assertFalse(row['approvalGranted'])
                self.assertFalse(row['liveBillingVerified'])
                parts = sum(map(Decimal, row['awsBreakdown'].values()))
                self.assertLess(abs(Decimal(row['aws']) - parts), Decimal('.0051'))

    def test_calendar_and_hours(self):
        row = estimate('full')
        self.assertEqual(row['workerLaunches'], 20865)
        self.assertEqual(row['awsBreakdown']['two_lb_ips'], '7.44000')
        self.assertEqual(row['awsBreakdown']['web_compute'], '42.24432')
        self.assertEqual(estimate('pilot')['workerLaunches'], 5241)
        self.assertEqual(estimate('light')['workerLaunches'], 3071)
        self.assertEqual(estimate('light', 28)['workerLaunches'], 2774)

    def test_vendor_extras(self):
        self.assertEqual(estimate('pilot', extra_monthly='10')['combined'], '133.88')
        for cost in ('NaN', 'Infinity', '-1'):
            with self.assertRaises(ValueError):
                estimate('pilot', extra_monthly=cost)
        with self.assertRaises(ValueError):
            estimate('pilot', 32)
