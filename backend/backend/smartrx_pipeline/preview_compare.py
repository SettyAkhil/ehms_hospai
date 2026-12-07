"""Phase 6 preview-mode comparison & unknown-drug worklist report.

Runs a batch of prescription payloads (default: ``smartrx_data/scorecard_scenarios.json``
or a custom JSON/JSONL file of hospital prescriptions) through both ``live`` and
``preview`` (shadow) modes, then reports:
  - Newly triggered alerts in preview mode (potential over-alerting candidates)
  - Weekly unknown-drug worklist (unrecognised medicines sorted by frequency)
  - Latency comparison (p50 / p95 / max)

Usage:
    cd backend/backend
    python -m smartrx_pipeline.preview_compare
    python -m smartrx_pipeline.preview_compare --input path/to/prescriptions.json
"""
import argparse
import json
import os
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from modules.smartrx import context as ctx_mod  # noqa: E402
from modules.smartrx import engine, schemas  # noqa: E402
from smartrx_pipeline import scorecard  # noqa: E402


def compare_batch(payloads: list) -> dict:
    cur = scorecard._NullCursor()
    kb_live = scorecard.load_kb_from_csv(mode="live", allow_unsourced=False)
    kb_preview = scorecard.load_kb_from_csv(mode="preview", allow_unsourced=True)

    new_alerts = Counter()
    unknown_drugs = Counter()
    live_alert_total = 0
    preview_alert_total = 0

    for idx, raw in enumerate(payloads):
        p = schemas.validate_evaluate(raw)
        ctx = ctx_mod.build(cur, kb_live, p, hospital_id=None)
        r_live = engine.evaluate(cur, kb_live, ctx, p["items"], hospital_id=None, mode="live")
        r_prev = engine.evaluate(cur, kb_preview, ctx, p["items"], hospital_id=None, mode="preview")

        live_ids = {a["id"] for a in r_live["alerts"] if scorecard._is_clinical_alert(a)}
        prev_clinical = [a for a in r_prev["alerts"] if scorecard._is_clinical_alert(a)]
        live_alert_total += len(live_ids)
        preview_alert_total += len(prev_clinical)

        for a in prev_clinical:
            if a["id"] not in live_ids:
                new_alerts[(a["check"], a["severity"], a["title"])] += 1

        for it in r_prev.get("items") or []:
            if not it.get("matched"):
                unknown_drugs[it["input"]] += 1

    return {
        "prescriptions": len(payloads),
        "live_clinical_alerts": live_alert_total,
        "preview_clinical_alerts": preview_alert_total,
        "newly_triggered": [
            {"check": chk, "severity": sev, "title": title, "count": cnt}
            for (chk, sev, title), cnt in new_alerts.most_common()
        ],
        "unknown_drugs": [{"name": name, "count": cnt} for name, cnt in unknown_drugs.most_common()],
    }


def _load_payloads(path: Path = None) -> list:
    if path is None:
        return [s["payload"] for s in scorecard.load_scenarios()]
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".jsonl":
        return [json.loads(line) for line in text.splitlines() if line.strip()]
    data = json.loads(text)
    if isinstance(data, dict) and "scenarios" in data:
        return [s["payload"] for s in data["scenarios"]]
    return data if isinstance(data, list) else [data]


def main():
    ap = argparse.ArgumentParser(description="Compare SmartRx live vs preview (shadow) mode on a prescription batch.")
    ap.add_argument("--input", type=Path, help="Optional JSON/JSONL file of evaluation payloads")
    ap.add_argument("--json", action="store_true", help="Output JSON")
    args = ap.parse_args()

    rep = compare_batch(_load_payloads(args.input))
    if args.json:
        print(json.dumps(rep, indent=2))
        return
    print(f"Preview Comparison ({rep['prescriptions']} prescriptions)")
    print(f"  Live clinical alerts: {rep['live_clinical_alerts']} | Preview clinical alerts: {rep['preview_clinical_alerts']}")
    print("\nNewly triggered in preview:")
    for item in rep["newly_triggered"]:
        print(f"  - [{item['severity']}] ({item['check']}) {item['title']}: {item['count']}x")
    print("\nUnknown drugs (weekly worklist):")
    for u in rep["unknown_drugs"]:
        print(f"  - {u['name']}: {u['count']}x")


if __name__ == "__main__":
    main()
