"""Generate thesis performance summaries from test observations and calibrated references."""
import argparse
import csv
import json
import math
import statistics
from collections import defaultdict
from pathlib import Path


def ratio(numerator, denominator):
    return numerator / denominator if denominator else None


def confusion(rows):
    tasks = defaultdict(list)
    for row in rows:
        if not row["task"] or not row["expected"] or not row["predicted"]:
            raise ValueError("Classification rows need a task, expected label and predicted label")
        tasks[row["task"]].append((row["expected"], row["predicted"]))
    reports = {}
    for task, pairs in sorted(tasks.items()):
        labels = sorted({label for pair in pairs for label in pair})
        matrix = {expected: {predicted: 0 for predicted in labels} for expected in labels}
        for expected, predicted in pairs:
            matrix[expected][predicted] += 1
        metrics = {}
        for label in labels:
            tp = matrix[label][label]
            positives = sum(row[label] for row in matrix.values())
            support = sum(matrix[label].values())
            metrics[label] = {"support": support, "precision": ratio(tp, positives),
                              "recall": ratio(tp, support), "f1": ratio(2 * tp, positives + support)}
        reports[task] = {"samples": len(pairs), "accuracy": ratio(sum(a == b for a, b in pairs), len(pairs)),
                         "confusion_expected_rows": matrix, "classes": metrics}
    return reports


def finite(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("Measurements must be finite")
    return number


def paired_errors(rows):
    grouped = defaultdict(list)
    for row in rows:
        grouped[(row["station"], row["metric"], row["unit"])].append(finite(row["measured"]) - finite(row["reference"]))
    return [{"station": station, "metric": metric, "unit": unit, "samples": len(errors),
             "mean_error": statistics.mean(errors), "mae": statistics.mean(map(abs, errors)),
             "rmse": math.sqrt(statistics.mean(error ** 2 for error in errors))}
            for (station, metric, unit), errors in sorted(grouped.items())]


def reliability(rows):
    trials = defaultdict(list)
    for row in rows:
        trials[(row["station"], row["workflow"])].append(row)
    report = []
    for (station, workflow), records in sorted(trials.items()):
        values = []
        successful = 0
        for row in records:
            outcome = row["success"].lower()
            if outcome not in ("true", "false"):
                raise ValueError("Reliability outcomes must be true or false")
            if outcome == "true":
                successful += 1
                if row["latency_ms"]:
                    latency = finite(row["latency_ms"])
                    if latency < 0:
                        raise ValueError("Latency cannot be negative")
                    values.append(latency)
        values.sort()
        report.append({"station": station, "workflow": workflow, "trials": len(records),
                       "successful": successful, "success_rate": ratio(successful, len(records)),
                       "timed_successes": len(values),
                       "median_ms": statistics.median(values) if values else None,
                       "p95_ms": values[math.ceil(0.95 * len(values)) - 1] if values else None})
    return report


def read_rows(path):
    with path.open(newline="", encoding="utf-8-sig") as stream:
        rows = list(csv.DictReader(stream))
    if not rows:
        raise ValueError(f"{path} contains no test observations")
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--classification", type=Path)
    parser.add_argument("--paired", type=Path)
    parser.add_argument("--reliability", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    sources = (("classification", args.classification, confusion), ("paired_measurements", args.paired, paired_errors),
               ("reliability", args.reliability, reliability))
    if not any(path for _, path, _ in sources):
        parser.error("Provide at least one test CSV")
    report = {key: analyze(read_rows(path)) for key, path, analyze in sources if path}
    output = json.dumps(report, indent=2, allow_nan=False)
    if args.output:
        with args.output.open("x", encoding="utf-8") as stream:
            stream.write(output + "\n")
    else:
        print(output)


if __name__ == "__main__":
    main()
