import unittest
from datetime import date
from forecast import forecast, predict


def run(values):
    return forecast({"productId": "test", "values": values}, date(2026, 12, 30))


class DemandTests(unittest.TestCase):
    def test_observed_history(self):
        for n in (1, 3, 6, 7, 15, 27, 28, 30):
            with self.subTest(days=n):
                f = run([10] * n)
                self.assertEqual(f["stage"], "preliminary" if n < 7 else "early" if n < 28 else "established")
                self.assertEqual((f["next7Days"], f["next30Days"]), (70, 300))
                self.assertEqual(len(f["dailyPredictions"]), 7)
                self.assertEqual(f["validation"] is None, n < 28)

    def test_missing_and_zero(self):
        for values in ([], [None] * 90):
            self.assertEqual(run(values)["status"], "insufficient")
            self.assertNotIn("next7Days", run(values))
        for n in (1, 3, 7, 15, 30):
            f = run([0] * n)
            self.assertEqual(f["status"], "no_sales")
            self.assertEqual(f["next30Days"], 0)
        f = run([None, 10, 0, None, 0])
        self.assertEqual((f["days"], f["sellingDays"]), (3, 1))
        self.assertEqual((f["next7Days"], f["next30Days"]), (23.333, 100))
        self.assertEqual(run([0] * 29 + [10])["stage"], "established")
        f = run([0] * 8 + [5] * 7)
        self.assertEqual(f["recentDailyDemand"], 5)
        self.assertEqual(f["next30Days"], 70)

    def test_missing_weekdays_keep_alignment(self):
        pattern = [1, 0, 4, 0, 3, 2, 1]
        values = pattern * 12
        values[40] = values[67] = None
        f = run(values)
        self.assertEqual(f["days"], 82)
        self.assertEqual(predict(f["state"], 7), pattern)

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
