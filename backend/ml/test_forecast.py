import unittest
from datetime import date
from forecast import forecast, predict


def run(values):
    return forecast({"productId": "test", "values": values}, date(2026, 12, 30))


class DemandTests(unittest.TestCase):
    def test_sparse(self):
        for values in ([], [5] * 27, [0] * 84 + [10] * 6, [0] * 90):
            self.assertNotIn("next7Days", run(values))
        self.assertEqual(run([0] * 90)["status"], "no_sales")

    def test_constant(self):
        f = run([1.25] * 90)
        self.assertEqual(f["model"], "mean")
        self.assertEqual(f["next7Days"], 8.75)
        self.assertEqual(f["next30Days"], 37.5)
        self.assertEqual(f["dailyPredictions"][-1]["date"], "2027-01-05")

    def test_weekly(self):
        pattern = [1, 0, 4, 0, 3, 2, 1]
        f = run(pattern * 12)
        self.assertEqual(f["model"], "weekday")
        self.assertEqual(f["validation"]["mae"], 0)
        self.assertEqual(predict(f["state"], 7), pattern)

    def test_level_change_and_spike(self):
        f = run([2] * 55 + [7] * 35)
        self.assertTrue(f["model"].startswith("ses"))
        self.assertLess(f["validation"]["mae"], f["validation"]["baselineMae"])
        self.assertLess(run([2] * 89 + [999999])["averageDailyDemand"], 3)
