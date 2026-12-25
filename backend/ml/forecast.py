"""Daily unit demand. Only dates, opaque product IDs and net quantities cross stdin."""
from datetime import date, timedelta
from statistics import mean, median
import json
import sys


def fit(values, offsets):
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
        # Offsets are relative to the forecast start. Missing dates must
        # never shift a sale onto a different weekday.
        groups = [[] for _ in range(7)]
        for offset, value in zip(offsets, clean):
            groups[offset % 7].append(value)
        if all(groups):
            models["weekday"] = [mean(group) for group in groups]
    return models


def predict(state, days):
    return [round(state[i % len(state)], 3) for i in range(days)]


def validated_model(y, offsets):
    # Rolling-origin validation. Never train on a validation week's observations.
    weeks = min(4, (len(y) - 21) // 7)
    errors = {}
    for offset in range(weeks * 7, 0, -7):
        cut = len(y) - offset
        for name, state in fit(y[:cut], offsets[:cut]).items():
            errors.setdefault(name, []).extend(
                abs(y[i] - round(state[offsets[i] % len(state)], 3))
                for i in range(cut, cut + 7))
    scores = {k: mean(v) for k, v in errors.items() if len(v) == weeks * 7}
    best = min(scores, key=scores.get)
    if scores[best] >= scores["mean"] * 0.95:
        best = "mean"
    validation = dict(days=weeks * 7, mae=round(scores[best], 3),
                      baselineMae=round(scores["mean"], 3))
    return best, fit(y, offsets)[best], validation


def forecast(product, start):
    values = product["values"]
    observed = [(i, x) for i, x in enumerate(values, -len(values)) if x is not None]
    y = [x for _, x in observed]
    active = sum(x > 0 for x in y)
    info = dict(productId=product["productId"], days=len(y), sellingDays=active)
    if not y:
        return dict(info, status="insufficient")
    if not active:
        return dict(info, status="no_sales", next7Days=0, next30Days=0, averageDailyDemand=0)

    if len(y) < 28:
        stage = "preliminary" if len(y) < 7 else "early"
        best, state, validation = "observed_mean", [mean(y)], None
        if stage == "early":
            info["recentDailyDemand"] = round(mean(y[-7:]), 3)
        # Round only the final totals, not each day's contribution.
        week, month = round(state[0] * 7, 3), round(state[0] * 30, 3)
    else:
        stage = "established"
        best, state, validation = validated_model(y, [i for i, _ in observed])
        daily = predict(state, 30)
        week, month = round(sum(daily[:7]), 3), round(sum(daily), 3)

    return dict(info, status="available", stage=stage, model=best, state=state, validation=validation,
                next7Days=week, next30Days=month,
                averageDailyDemand=round(state[0] if len(state) == 1 else month / 30, 3),
                dailyPredictions=[dict(date=str(start + timedelta(days=i)), quantity=q)
                                  for i, q in enumerate(predict(state, 7))])


if __name__ == "__main__":
    payload = json.load(sys.stdin)
    if sys.argv[1:] == ["--replay"]:
        # A saved forecast's state starts on its original forecast date.
        output = predict(payload["state"], 30)
    else:
        day = date.fromisoformat(payload["day"])
        output = [forecast(p, day) for p in payload["products"]]
    json.dump(output, sys.stdout, allow_nan=False)
