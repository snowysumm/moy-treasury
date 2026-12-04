"""Point-in-time technical-only experiments on the fixed 2330 / 0050 pair."""
import json
import math

import numpy as np
from sklearn.base import clone
from sklearn.ensemble import (HistGradientBoostingClassifier, HistGradientBoostingRegressor,
                              RandomForestClassifier, RandomForestRegressor)
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from threadpoolctl import threadpool_limits

from scripts.research_history import ROOT, write_json

VERSION = "0.6.0"
CAPITAL, COMMISSION, MIN_FEE, SLIPPAGE, TAX = 30000, .001425, 20, .001, .003


def read(code):
    return json.loads((ROOT / f"{code}.json").read_text(encoding="utf-8"))


def closes(snapshot):
    return {day: row[3] for group in snapshot["months"].values()
            for day, row in group["rows"].items() if row[3] is not None}


def prepare(stock, benchmark):
    actual, base = closes(stock), closes(benchmark)
    dates = sorted(actual.keys() | base.keys())
    raw = np.array([actual.get(d, np.nan) for d in dates])
    benchmark_raw = np.array([base.get(d, np.nan) for d in dates])
    for split_day, ratio in benchmark["splits"].items():
        benchmark_raw[np.array(dates) < split_day] /= ratio
    features = np.full((len(dates), 8), np.nan)
    for i in range(60, len(dates)):
        stock_window, base_window = raw[i-60:i+1], benchmark_raw[i-60:i+1]
        if not np.isfinite(stock_window).all() or any(
            (np.datetime64(dates[j]) - np.datetime64(dates[j-1])).astype(int) > 16
            for j in range(i-59, i+1)
        ):
            continue
        returns = stock_window[1:] / stock_window[:-1] - 1
        momenta = [stock_window[-1] / stock_window[-1-k] - 1 for k in (1, 5, 20, 60)]
        relative_20 = momenta[2] - (base_window[-1] / base_window[-21] - 1)
        features[i] = (*momenta, np.std(returns[-20:]), np.std(returns),
                       stock_window[-1]/np.mean(stock_window[-20:])-1, relative_20)
    return dates, raw, benchmark_raw, features


def models():
    return {
        "Logistic + Ridge": (make_pipeline(StandardScaler(), LogisticRegression(max_iter=500)),
                             make_pipeline(StandardScaler(), Ridge(alpha=10))),
        "Random Forest": (RandomForestClassifier(n_estimators=80, max_depth=3, min_samples_leaf=15, random_state=6),
                          RandomForestRegressor(n_estimators=80, max_depth=3, min_samples_leaf=15, random_state=6)),
        "HistGradientBoosting": (HistGradientBoostingClassifier(max_iter=45, max_leaf_nodes=7, random_state=6),
                                 HistGradientBoostingRegressor(max_iter=45, max_leaf_nodes=7, random_state=6)),
    }


def trade(entry, exit_, cash):
    buy, sell = entry * (1 + SLIPPAGE), exit_ * (1 - SLIPPAGE)
    shares = int(max(0, cash - MIN_FEE) // buy)
    while shares and shares * buy + max(MIN_FEE, shares * buy * COMMISSION) > cash:
        shares -= 1
    if not shares:
        return 0.0
    return (shares * (sell - buy) - max(MIN_FEE, shares * buy * COMMISSION)
            - max(MIN_FEE, shares * sell * COMMISSION) - shares * sell * TAX) / cash


def evaluate(records, horizon):
    probabilities, estimates, estimated_excess, labels, excess, entry, exit_ = np.array(records).T
    cash, peak, drawdown = CAPITAL, CAPITAL, 0.0
    period_returns = []
    for chance, prediction, buy, sell in zip(probabilities, estimates, entry, exit_):
        result = trade(buy, sell, cash) if chance >= .55 and prediction > 0 else 0.0
        period_returns.append(result)
        cash *= 1 + result
        peak = max(peak, cash)
        drawdown = min(drawdown, cash / peak - 1)
    actual = exit_ / entry - 1
    std = np.std(period_returns)
    # Calibration residual is also reported by probability bucket.
    bins = []
    for low in (0, .25, .5, .75):
        mask = (probabilities >= low) & (probabilities < (low + .25) if low < .75 else probabilities <= 1)
        if mask.any():
            bins.append([low, int(mask.sum()), float(probabilities[mask].mean()), float(labels[mask].mean())])
    return {"n": len(records), "brier": float(np.mean((probabilities-labels)**2)),
            "mae": float(np.mean(np.abs(estimates-actual))), "calibration": bins,
            "net": cash / CAPITAL - 1, "drawdown": drawdown,
            "sharpe": float(np.mean(period_returns) / std * math.sqrt(252/horizon)) if std else None,
            "meanExcess": float(np.mean(excess)),
            "excessMae": float(np.mean(np.abs(estimated_excess-excess)))}


def buy_hold(prices):
    """Buy whole shares (including odd lots) once and mark to close until the final exit."""
    raw = prices[np.isfinite(prices)]
    buy = raw[0] * (1 + SLIPPAGE)
    shares = int((CAPITAL - MIN_FEE) // buy)
    while shares and shares * buy + max(MIN_FEE, shares * buy * COMMISSION) > CAPITAL:
        shares -= 1
    cash = CAPITAL - shares * buy - (max(MIN_FEE, shares * buy * COMMISSION) if shares else 0)
    values = np.r_[CAPITAL, cash + shares * raw]
    values[-1] = CAPITAL * (1 + trade(raw[0], raw[-1], CAPITAL))
    change = values[1:] / values[:-1] - 1
    spread = np.std(change)
    return {"net": float(values[-1]/CAPITAL - 1), "n": len(raw),
            "drawdown": float(np.min(values / np.maximum.accumulate(values) - 1)),
            "sharpe": float(np.mean(change) / spread * math.sqrt(252)) if spread else None}


def experiment(prepared, h):
    dates, raw, bench, x = prepared
    # Observe close at i, execute next session's close. Exit h sessions after entry.
    candidates = np.arange(len(dates) - h - 1)
    entry, exit_ = raw[candidates+1], raw[candidates+h+1]
    y = exit_ / entry - 1
    excess = y - (bench[candidates+h+1] / bench[candidates+1] - 1)
    eligible = np.isfinite(x[candidates]).all(axis=1) & np.isfinite(y) & np.isfinite(excess)
    for i in candidates[eligible]:
        if not np.isfinite(raw[i+1:i+h+2]).all():
            eligible[i] = False
    first_val, first_test = int(len(dates)*.60), int(len(dates)*.80)
    validation = candidates[(candidates >= first_val) & (candidates + h + 1 < first_test)
                            & ((candidates-first_val) % (h+1) == 0) & eligible]
    test = candidates[(candidates >= first_test) & ((candidates-first_test) % (h+1) == 0) & eligible]
    result = {"horizon": h, "validationFrom": dates[first_val], "testFrom": dates[first_test],
              "holdoutThrough": dates[-1], "validation": {}, "test": {}, "prediction": None,
              "status": "尚無可靠預測"}
    if not len(validation) or not len(test):
        return result
    for label, points in [("validation", validation), ("test", test)]:
        records = {name: [] for name in ("歷史平均", *models())}
        used = []
        for i in points:
            # Strict purge: no sample whose forward label touches the prediction date.
            # The stride also prevents overlapping targets within a fit.
            train = candidates[(candidates + h + 1 < i) & (candidates % (h+1) == 0) & eligible]
            if len(train) < 10 or len(np.unique(y[train] > 0)) < 2:
                continue
            reality = (int(y[i] > 0), excess[i], entry[i], exit_[i])
            baseline = (np.mean(y[train] > 0), np.mean(y[train]), np.mean(excess[train]), *reality)
            records["歷史平均"].append(baseline)
            used.append(i)
            for name, (classifier, regressor) in models().items():
                classifier.fit(x[train], y[train] > 0)
                regressor.fit(x[train], y[train])
                relative = clone(regressor).fit(x[train], excess[train])
                records[name].append((classifier.predict_proba(x[i:i+1])[0, 1],
                                      regressor.predict(x[i:i+1])[0], relative.predict(x[i:i+1])[0], *reality))
        result[label] = {name: evaluate(rows, h) for name, rows in records.items() if rows}
        if used:
            result[label]["買入持有"] = buy_hold(raw[used[0]+1:used[-1]+h+2])
            if label == "test":
                realized = y[used]
                result["historicalScenarios"] = {
                    "quantiles": np.quantile(realized, [.05, .10, .50, .90]).tolist(),
                    "downsideFrequency": float(np.mean(realized < 0)), "n": len(used),
                }
    result["reason"] = ("僅以現存的單一個股做時序研究，缺乏包含下市股票的點時名單、"
                        "獨立外部驗證及含息交易成本樣本，因此不發布可用預測。")
    return result


def main():
    stock, benchmark = read("2330"), read("0050")
    prepared = prepare(stock, benchmark)
    with threadpool_limits(limits=1):
        reports = [experiment(prepared, h) for h in (5, 20, 60)]
    data = {"version": VERSION, "symbol": "2330", "benchmark": "0050", "start": prepared[0][0],
            "end": prepared[0][-1], "target": "個股價格報酬；0050 已按已知分割調整，兩者均未計股利",
            "costs": {"capital": CAPITAL, "commission": COMMISSION, "minimum": MIN_FEE,
                      "slippagePerSide": SLIPPAGE, "sellTax": TAX}, "reports": reports}
    write_json(ROOT / "model.json", data)


if __name__ == "__main__":
    main()
