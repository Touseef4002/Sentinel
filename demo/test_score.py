"""Offline checks for the published scoring rules."""
import csv
import json
from pathlib import Path
import unittest
from score import match, summary, p95


class Scoring(unittest.TestCase):
    def test_window_boundaries_and_wrong_signal(self):
        run = {"injected": 1000, "test": {"end": 2000}, "kind": "latency",
               "events": [{"incident_id": i, "end_ms": end, "kind": kind, "seen": end+50}
                          for i, (end, kind) in enumerate([(1000, "errors"), (1500, "errors"),
                                                         (2001, "latency")], 1)]}
        self.assertIsNone(match(run))
        self.assertEqual(run["false_positives"], 2)
        run["events"][2]["end_ms"] = 2000
        self.assertEqual(match(run), 3)
        self.assertEqual(run["extra_incidents"], 1)
        self.assertEqual(run["window_ms"], 1000)

    def test_denominators(self):
        miss = dict(origin="orders", threshold=[], graph=[], count=0, mechanism_result="undetermined",
                    false_positives=0, extra_incidents=0)
        hit = dict(miss, graph=["gateway","orders","payments","other"], count=4, detected_ms=30000)
        scored = summary([miss,hit])
        self.assertEqual(scored["recall"], 0.5)
        self.assertEqual(scored["top1"]["graph"], 0)
        self.assertEqual(scored["eligible_top3"], 1)
        self.assertEqual(scored["graph_top3"], 1)
        self.assertIsNone(summary([miss])["precision"])

    def test_published_runs(self):
        for name in ("week9", "week9-serial", "week9-retest", "week10"):
            data = json.loads(Path("evaluations", name+".json").read_text())
            for run in data["runs"]:
                self.assertEqual(match(run) is not None, "detected_ms" in run)
                self.assertEqual(list(run["control"]["responses"]), ["200"])
                self.assertEqual(list(run["test"]["responses"]), [str(run["status"])])
            self.assertEqual(summary(data["runs"]), data["summary"])
            for query in data["queries"].values():
                self.assertEqual(p95(query["ms"]), query["p95_ms"])

    def test_week10_connection_evidence(self):
        runs = json.loads(Path("evaluations/week10.json").read_text())["runs"]
        crashes = [r for r in runs if r["arm"] == "crash"]
        self.assertEqual(len(crashes), 2)
        for run in crashes:
            self.assertEqual(run["threshold"], ["gateway"])
            self.assertEqual(run["graph"], ["orders", "gateway"])
            self.assertEqual(run["report"]["verified"], ["T1"])
            self.assertEqual(run["report"]["facts"], {"T1": "Caller could not connect to this dependency"})

    def test_grounding_worksheet(self):
        expected = []
        for name in ("week9-retest", "week10"):
            for run in json.loads(Path("evaluations", name + ".json").read_text())["runs"]:
                report = run.get("report", {})
                if report.get("source") == "local":
                    facts = " | ".join(ref + " " + report["facts"][ref] for ref in report["citations"])
                    expected.append([name + run["suffix"], run["graph"][0], report["explanation"], facts])
        with Path("evaluations/grounding-review.csv").open(encoding="utf-8", newline="") as source:
            rows = list(csv.reader(source))[1:]
        self.assertEqual([row[:4] for row in rows], expected)

    def test_small_exports(self):
        for name in ("week9-before", "week9-after"):
            probes = json.loads(Path("evaluations", name+".json").read_text())
            for row in probes:
                self.assertEqual(sum(row["http"].values()), 30 * row["burst"] / row["interval_s"])
                self.assertEqual(row["http"]["200"], row["visible"])
                self.assertEqual(row["max_pending"], max(a-v for _, a, v in row["seconds_accepted_visible"]))
                self.assertEqual(row["seconds_accepted_visible"][-1][1:], [row["visible"]]*2)


if __name__ == "__main__":
    unittest.main()
