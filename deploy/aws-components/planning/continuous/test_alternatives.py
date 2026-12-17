import unittest
from alternatives import D, compare


class Alternatives(unittest.TestCase):
    def test_retaining_alb_exceeds_cap(self):
        for name in ['light', 'pilot', 'full']:
            rows = list(compare(name))
            self.assertEqual(len(rows), 5)
            self.assertTrue(all(D(r[4]) < 0 for r in rows[:2]))
            self.assertEqual(rows[0][2], rows[0][3])
            for r in rows[2:]:
                self.assertEqual(D(r[3])-D(r[2]), 0)

    def test_budget_sensitivity(self):
        rows = list(compare('pilot'))
        self.assertEqual(rows[2][2:5], ('67.84', '67.84', '4.73'))
        self.assertEqual(rows[3][4], '8.53')
        self.assertTrue(all(D(r[4]) < 0 for r in compare('pilot', '8.54')))
        self.assertTrue(all(D(r[4]) < 0 for r in compare('full')))
        self.assertGreater(D(list(compare('pilot','4.72'))[2][4]), 0)
        self.assertLess(D(list(compare('pilot','4.73'))[2][4]), 0)
        self.assertLess(D(list(compare('pilot','4.74'))[2][4]), D('-0.01'))
        for x in ['NaN', '-1', 'Infinity']:
            with self.assertRaises(ValueError):
                list(compare('pilot', x))
