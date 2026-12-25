"""Daily unit demand. Only dates, opaque product IDs and net quantities cross stdin."""
from datetime import date, timedelta
from statistics import mean, median
import json
import sys


def fit(values):
    # Limit isolated spikes relative to typical nonzero sales, keeping zero days.
    positive = [x for x in values if x > 0]
    cap = 5 * median(positive) if positive else 0
    clean = [min(x, cap) for x in values]
    models = {"mean": [mean(clean)]}
    for alpha in (0.15, 0.4):
        level = clean[0]
        for x in clean[1:]:
            level += alpha * (x - level)
        models[f"ses_{alpha}"] = [level]
    if len(clean) >= 28:
        # Index zero is the same weekday as the first future day.
        models["weekday"] = [mean(clean[i::7]) for i in
                             ((len(clean) + j) % 7 for j in range(7))]
    return models


def predict(state, days):
    return [round(state[i % len(state)], 3) for i in range(days)]


def forecast(product, start):
    y = product["values"]
    active = sum(x > 0 for x in y)
    info = dict(productId=product["productId"], days=len(y), sellingDays=active)
    if len(y) < 28 or active < 7:
        return dict(info, status="no_sales" if not active and len(y) >= 28 else "insufficient")

    # Rolling-origin validation. Never train on a validation week's observations.
    weeks = min(4, (len(y) - 21) // 7)
    errors = {}
    for offset in range(weeks * 7, 0, -7):
        cut = len(y) - offset
        for name, state in fit(y[:cut]).items():
            errors.setdefault(name, []).extend(
                abs(a - b) for a, b in zip(y[cut:cut + 7], predict(state, 7)))
    scores = {k: mean(v) for k, v in errors.items() if len(v) == weeks * 7}
    best = min(scores, key=scores.get)
    if scores[best] >= scores["mean"] * 0.95:
        best = "mean"
    state = fit(y)[best]
    daily = predict(state, 30)
    validation = dict(days=weeks * 7, mae=round(scores[best], 3),
                      baselineMae=round(scores["mean"], 3))
    return dict(info, status="available", model=best, state=state, validation=validation,
                next7Days=round(sum(daily[:7]), 3), next30Days=round(sum(daily), 3),
                averageDailyDemand=round(mean(daily), 3),
                dailyPredictions=[dict(date=str(start + timedelta(days=i)), quantity=q)
                                  for i, q in enumerate(daily[:7])])


if __name__ == "__main__":
    payload = json.load(sys.stdin)
    if sys.argv[1:] == ["--replay"]:
        # A saved forecast's state starts on its original forecast date.
        output = predict(payload["state"], 30)
    else:
        day = date.fromisoformat(payload["day"])
        output = [forecast(p, day) for p in payload["products"]]
    json.dump(output, sys.stdout, allow_nan=False)
