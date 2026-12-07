"""SmartRx Phase 2 clinical safety scorecard.

Evaluates a curated scenario suite (default: ``smartrx_data/scorecard_scenarios.json``)
against the deterministic SmartRx engine in both ``live`` (approved-only) and
``preview`` (approved + draft) modes.

Runs either directly from the staged CSV/TSV files in ``SMARTRX_DATA_DIR`` (no
database required) or against PostgreSQL when ``--db`` is passed.

Usage:
    cd backend/backend
    python -m smartrx_pipeline.scorecard
    python -m smartrx_pipeline.scorecard --baseline-20
    python -m smartrx_pipeline.scorecard --json
    python -m smartrx_pipeline.scorecard --db
"""
import argparse
import csv
import json
import os
import sys
import time
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from modules.smartrx import context as ctx_mod  # noqa: E402
from modules.smartrx import engine, knowledge, provenance, schemas  # noqa: E402
from modules.smartrx.config import DATA_DIR  # noqa: E402
from modules.smartrx.knowledge import KnowledgeBase  # noqa: E402
from modules.smartrx.textnorm import build_moiety_map, name_key  # noqa: E402

DEFAULT_SCENARIOS_PATH = DATA_DIR / "scorecard_scenarios.json"
SEVERITY_ORDER = {"info": 0, "warning": 1, "critical": 2}

RULE_NAME_ALIASES = {
    "regular insulin": {"token": "insulin"},
    "sodium valproate": {"names": ["valproate", "valproic acid"]},
    "benzylpenicillin": {"names": ["penicillin g"]},
    "phenoxymethylpenicillin": {"names": ["penicillin v"]},
    "benzathine benzylpenicillin": {"names": ["penicillin g"]},
    "procaine benzylpenicillin": {"names": ["penicillin g"]},
    "cefalexin": {"names": ["cephalexin"]},
}


class _NullCursor:
    """Minimal DB-API cursor stub for running engine.evaluate offline against CSV knowledge."""

    def execute(self, *_args, **_kwargs):
        return None

    def fetchall(self):
        return []

    def fetchone(self):
        return None


def _read_csv(path: Path):
    if not path.exists():
        return []
    with open(path, "r", encoding="utf-8-sig", errors="ignore", newline="") as f:
        return list(csv.DictReader(f))


def _read_tsv(path: Path):
    if not path.exists():
        return []
    with open(path, "r", encoding="utf-8-sig", errors="ignore", newline="") as f:
        return list(csv.DictReader(f, delimiter="\t"))


def _build_substance_index(data_dir: Path):
    rows = _read_tsv(data_dir / "SubstanceMaster.txt")
    subs = []
    for r in rows:
        ident = (r.get("Identifier") or r.get("identifier") or "").strip()
        name = (r.get("Substance Name") or r.get("substance_name") or "").strip()
        if ident and name:
            subs.append((ident, name))
    id_to_moiety, rep = build_moiety_map(subs)
    token_index = {}
    for key, moiety in rep.items():
        for tok in key:
            token_index.setdefault(tok, set()).add(moiety)
    substances = [(ident, name, id_to_moiety[ident]) for ident, name in subs]
    return substances, rep, token_index


def _load_synonyms_map(data_dir: Path):
    out = {}
    for r in _read_csv(data_dir / "drug_synonyms.csv"):
        syn = (r.get("synonym") or "").strip().lower()
        comps = [c.strip() for c in (r.get("components") or "").split("|") if c.strip()]
        if syn and comps:
            out[syn] = comps
    return out


def _resolve_names(names, rep, token_index, synonyms_map):
    found = set()
    for raw in names:
        n = (raw or "").strip().lower()
        if not n:
            continue
        alias = RULE_NAME_ALIASES.get(n, {})
        if not alias and n in synonyms_map and name_key(n) not in rep:
            alias = {"names": synonyms_map[n]}
        if "token" in alias:
            found |= token_index.get(alias["token"], set())
        for cand in alias.get("names", [n]):
            k = name_key(cand)
            if k in rep:
                found.add(rep[k])
    return found


def _row_allowed(filename: str, row: dict, statuses: set, allow_unsourced: bool) -> tuple[bool, str, str, dict]:
    prov, fields = provenance.effective(filename, row)
    status = (row.get("status") or provenance.DEFAULT_STATUS.get(filename, "draft")).strip().lower()
    if status not in statuses:
        return False, status, prov, fields
    if prov == "unsourced" and not allow_unsourced and filename not in provenance.TAXONOMY_FILES:
        return False, status, prov, fields
    return True, status, prov, fields


def _num_or_none(val):
    if val is None or str(val).strip() == "":
        return None
    try:
        return float(val)
    except ValueError:
        return None


def load_kb_from_csv(data_dir: Path = None, mode: str = "live", allow_unsourced: bool = None) -> KnowledgeBase:
    """Build an in-memory KnowledgeBase directly from staged CSV/TSV files."""
    data_dir = Path(data_dir or DATA_DIR)
    statuses = {"approved"} if mode == "live" else {"approved", "draft"}
    if allow_unsourced is None:
        allow_unsourced = mode != "live"

    kb = KnowledgeBase(version=f"csv-{mode}")
    substances, rep, token_index = _build_substance_index(data_dir)
    for ident, name, moiety in substances:
        kb.name_to_moiety[name.lower()] = moiety
        kb.key_to_moiety.setdefault(name_key(name), moiety)
        if ident == moiety:
            kb.moiety_name[moiety] = name

    synonyms_map = _load_synonyms_map(data_dir)
    for syn, comps in synonyms_map.items():
        moieties = _resolve_names(comps, rep, token_index, synonyms_map)
        if moieties:
            kb.synonyms[syn] = moieties

    # Drug classes
    for r in _read_csv(data_dir / "drug_classes.csv"):
        ok, status, _, _ = _row_allowed("drug_classes.csv", r, statuses, allow_unsourced)
        if not ok:
            continue
        code = (r.get("class_code") or "").strip()
        cname = (r.get("class_name") or "").strip()
        members = _resolve_names([m for m in (r.get("members") or "").split("|") if m.strip()], rep, token_index, synonyms_map)
        alert_on_dup = (r.get("alert_on_duplicate") or "").strip().lower() == "true"
        dup_sev = (r.get("duplicate_severity") or "warning").strip().lower()
        dup_note = (r.get("duplicate_note") or "").strip() or None
        kb.classes[code] = {
            "name": cname,
            "status": status,
            "members": members,
            "alert_on_duplicate": alert_on_dup,
            "duplicate_severity": dup_sev,
            "duplicate_note": dup_note,
        }
        for m in members:
            kb.moiety_classes.setdefault(m, set()).add(code)
        for alias in filter(None, (a.strip().lower() for a in (r.get("aliases") or "").split("|"))):
            kb.alias_to_class[alias] = code
        kb.alias_to_class.setdefault(cname.lower(), code)
        kb.alias_to_class.setdefault(code.lower().replace("_", " "), code)

    # Cross-reactivity
    for r in _read_csv(data_dir / "cross_reactivity.csv"):
        ok, status, prov, f = _row_allowed("cross_reactivity.csv", r, statuses, allow_unsourced)
        if not ok:
            continue
        kb.cross.append({
            "from_class": r.get("from_class"),
            "to_class": r.get("to_class"),
            "severity": r.get("severity") or "warning",
            "message": r.get("message") or "",
            "recommendation": r.get("recommendation") or "",
            "source": r.get("source") or "",
            "status": status,
            "provenance": prov,
            "source_id": f["source_id"],
            "source_page": f["source_page"],
        })

    # Clinical rules
    for rid, r in enumerate(_read_csv(data_dir / "clinical_rules.csv"), start=1):
        ok, status, prov, f = _row_allowed("clinical_rules.csv", r, statuses, allow_unsourced)
        if not ok:
            continue
        dname = (r.get("drug_name") or "").strip()
        moieties = _resolve_names([dname], rep, token_index, synonyms_map)
        if not moieties:
            continue
        kb.rules.append({
            "id": rid,
            "drug_name": dname,
            "category": r.get("category") or "",
            "parameter": r.get("parameter") or "",
            "operator": r.get("operator") or "",
            "threshold": r.get("threshold") or "",
            "unit": r.get("unit") or "",
            "severity": (r.get("severity") or "warning").lower(),
            "is_blocking": (r.get("is_blocking") or "").lower() == "true",
            "message": r.get("message") or "",
            "recommendation": r.get("recommendation") or "",
            "source": r.get("source") or "",
            "status": status,
            "provenance": prov,
            "source_id": f["source_id"],
            "source_page": f["source_page"],
            "moieties": moieties,
        })

    # Interactions (curated + label candidates)
    ix_id = 1
    for fname, default_ev in (("drug_interactions.csv", "curated"), ("interaction_label_candidates.csv", "label_text")):
        for r in _read_csv(data_dir / fname):
            ok, status, prov, f = _row_allowed(fname, r, statuses, allow_unsourced)
            if not ok:
                continue
            a_kind, a_ref = (r.get("a_kind") or "").strip(), (r.get("a") or "").strip()
            b_kind, b_ref = (r.get("b_kind") or "").strip(), (r.get("b") or "").strip()
            a_set = _resolve_names([a_ref], rep, token_index, synonyms_map) if a_kind == "substance" else set((kb.classes.get(a_ref) or {}).get("members") or ())
            b_set = _resolve_names([b_ref], rep, token_index, synonyms_map) if b_kind == "substance" else set((kb.classes.get(b_ref) or {}).get("members") or ())
            if not a_set or not b_set:
                continue
            ix = {
                "id": ix_id,
                "a_kind": a_kind,
                "a_ref": a_ref,
                "b_kind": b_kind,
                "b_ref": b_ref,
                "a": a_set,
                "b": b_set,
                "severity": (r.get("severity") or "info").lower(),
                "mechanism": r.get("mechanism") or "",
                "message": r.get("message") or "",
                "recommendation": r.get("recommendation") or "",
                "source": r.get("source") or "",
                "evidence": (r.get("evidence") or default_ev).strip(),
                "excerpt": r.get("excerpt") or f.get("source_quote") or "",
                "status": status,
                "provenance": prov,
                "source_id": f["source_id"],
                "source_page": f["source_page"],
            }
            idx = len(kb.interactions)
            kb.interactions.append(ix)
            for m in a_set | b_set:
                kb.ix_by_moiety.setdefault(m, []).append(idx)
            ix_id += 1

    # Dose limits
    for r in _read_csv(data_dir / "dose_limits.csv"):
        ok, status, prov, f = _row_allowed("dose_limits.csv", r, statuses, allow_unsourced)
        if not ok:
            continue
        moieties = _resolve_names([r.get("drug") or ""], rep, token_index, synonyms_map)
        for m in moieties:
            kb.dose_limits.setdefault(m, []).append({
                "population": (r.get("population") or "adult").strip().lower(),
                "max_single_mg": _num_or_none(r.get("max_single_mg")),
                "max_daily_mg": _num_or_none(r.get("max_daily_mg")),
                "max_mg_per_kg_day": _num_or_none(r.get("max_mg_per_kg_day")),
                "max_doses_per_week": _num_or_none(r.get("max_doses_per_week")),
                "note": r.get("note") or "",
                "source": r.get("source") or "",
                "status": status,
                "provenance": prov,
                "source_id": f["source_id"],
                "source_page": f["source_page"],
            })

    # Reproductive risk
    for rid, r in enumerate(_read_csv(data_dir / "reproductive_risk.csv"), start=1):
        ok, status, prov, f = _row_allowed("reproductive_risk.csv", r, statuses, allow_unsourced)
        if not ok:
            continue
        tk, target = (r.get("target_kind") or "").strip(), (r.get("target") or "").strip()
        moieties = _resolve_names([target], rep, token_index, synonyms_map) if tk == "substance" else set((kb.classes.get(target) or {}).get("members") or ())
        if not moieties:
            continue
        label = kb.moiety_label(next(iter(moieties))) if tk == "substance" else (kb.classes.get(target) or {}).get("name", target)
        kb.repro.append({
            "id": rid,
            "moieties": moieties,
            "context": (r.get("context") or "pregnancy").strip().lower(),
            "severity": (r.get("severity") or "warning").lower(),
            "message": r.get("message") or "",
            "recommendation": r.get("recommendation") or "",
            "source": r.get("source") or "",
            "status": status,
            "provenance": prov,
            "source_id": f["source_id"],
            "source_page": f["source_page"],
            "label": label,
        })

    # Antibiotic policy
    for r in _read_csv(data_dir / "antibiotic_policy.csv"):
        ok, status, prov, f = _row_allowed("antibiotic_policy.csv", r, statuses, allow_unsourced)
        if not ok:
            continue
        for m in _resolve_names([r.get("drug") or ""], rep, token_index, synonyms_map):
            kb.policy[m] = {
                "tier": (r.get("tier") or "reserve").strip().lower(),
                "restricted_to": r.get("restricted_to") or "",
                "requires_justification": (r.get("requires_justification") or "").lower() == "true",
                "message": r.get("message") or "",
                "source": r.get("source") or "",
                "status": status,
                "provenance": prov,
                "source_id": f["source_id"],
                "source_page": f["source_page"],
            }

    # Hepatic rules (optional staged CSV)
    for hid, r in enumerate(_read_csv(data_dir / "hepatic_rules.csv"), start=1):
        ok, status, prov, f = _row_allowed("hepatic_rules.csv", r, statuses, allow_unsourced)
        if not ok:
            continue
        for m in _resolve_names([r.get("drug") or r.get("drug_name") or ""], rep, token_index, synonyms_map):
            kb.hepatic_rules.setdefault(m, []).append({
                "id": hid,
                "condition": (r.get("condition") or "any_impairment").strip().lower(),
                "severity": (r.get("severity") or "warning").strip().lower(),
                "message": r.get("message") or "",
                "recommendation": r.get("recommendation") or "",
                "source": r.get("source") or "",
                "status": status,
                "provenance": prov,
                "source_id": f["source_id"],
                "source_page": f["source_page"],
            })

    # Attach jurisdictions
    jur_path = data_dir / "source_jurisdiction.csv"
    jur = {}
    for r in _read_csv(jur_path):
        if r.get("source_id"):
            jur[r["source_id"].strip()] = (r.get("jurisdiction") or "").strip() or None
    all_rows = list(kb.rules) + list(kb.cross) + list(kb.interactions) + list(kb.repro) + list(kb.policy.values())
    for lst in kb.hepatic_rules.values():
        all_rows.extend(lst)
    for limits in kb.dose_limits.values():
        all_rows.extend(limits)
    for d in all_rows:
        d["jurisdiction"] = jur.get(d.get("source_id")) if d.get("source_id") else None

    kb.loaded_at = time.monotonic()
    return kb


def load_scenarios(path: Path = None, baseline_only: bool = False) -> list:
    path = Path(path or DEFAULT_SCENARIOS_PATH)
    data = json.loads(path.read_text(encoding="utf-8"))
    scenarios = data.get("scenarios") or []
    if baseline_only:
        scenarios = [s for s in scenarios if s.get("baseline_20")]
    return scenarios


def _is_clinical_alert(alert: dict) -> bool:
    """True for substantive clinical safety alerts (excludes coverage/missing-lab info prompts)."""
    if alert.get("check") == "coverage":
        return False
    if str(alert.get("id") or "").startswith(("renal-unknown-", "allergy-unmapped-", "unmapped-")):
        return False
    return True


def evaluate_scenario(cur, kb: KnowledgeBase, scenario: dict, mode: str = "live") -> dict:
    validated = schemas.validate_evaluate(scenario["payload"])
    t0 = time.perf_counter()
    ctx = ctx_mod.build(cur, kb, validated, hospital_id=None)
    result = engine.evaluate(cur, kb, ctx, validated["items"], hospital_id=None, mode=mode)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    expected = scenario["expected"]
    clinical_alerts = [a for a in result["alerts"] if _is_clinical_alert(a)]
    actionable_alerts = [a for a in clinical_alerts if SEVERITY_ORDER.get(a["severity"], 0) >= SEVERITY_ORDER["warning"]]
    min_sev = SEVERITY_ORDER.get(scenario.get("min_severity") or "warning", 1)
    expected_checks = set(scenario.get("expected_checks") or [])

    passed = False
    outcome = "unknown"

    if expected == "must_alert":
        matching = [
            a for a in clinical_alerts
            if SEVERITY_ORDER.get(a["severity"], 0) >= min_sev
            and (not expected_checks or a.get("check") in expected_checks)
        ]
        # Fallback: if expected_checks wasn't matched strictly, still check if any actionable alert fired
        if not matching and not expected_checks:
            matching = actionable_alerts
        passed = bool(matching)
        outcome = "caught" if passed else "missed"
    elif expected == "must_not_alert":
        passed = len(actionable_alerts) == 0
        outcome = "quiet" if passed else "false_alarm"
    elif expected == "must_flag_unknown":
        verdicts = {(it.get("assessment") or {}).get("verdict") for it in result.get("items") or []}
        flagged = (
            result.get("check_status") == "partial"
            or bool(verdicts & {"unmapped", "not_covered"})
            or any(a.get("check") == "coverage" or str(a.get("id") or "").startswith(("renal-unknown-", "allergy-unmapped-")) for a in result["alerts"])
        )
        passed = flagged
        outcome = "caught" if passed else "missed"

    return {
        "id": scenario["id"],
        "category": scenario["category"],
        "title": scenario["title"],
        "expected": expected,
        "outcome": outcome,
        "passed": passed,
        "elapsed_ms": elapsed_ms,
        "check_status": result.get("check_status"),
        "alert_count": len(clinical_alerts),
        "actionable_alerts": [
            {"id": a["id"], "check": a["check"], "severity": a["severity"], "title": a["title"], "knowledge_status": a.get("knowledge_status")}
            for a in actionable_alerts
        ],
    }


def _percentile(values, pct: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    idx = min(len(s) - 1, max(0, int(round((pct / 100.0) * (len(s) - 1)))))
    return round(s[idx], 2)


def run_mode(cur, kb: KnowledgeBase, scenarios: list, mode: str) -> dict:
    results = [evaluate_scenario(cur, kb, s, mode=mode) for s in scenarios]
    by_cat = defaultdict(lambda: {
        "total": 0, "must_alert": 0, "caught": 0, "missed": 0,
        "must_not_alert": 0, "quiet": 0, "false_alarms": 0,
        "unknown_total": 0, "unknown_caught": 0, "unknown_missed": 0,
    })

    latencies = []
    for r in results:
        latencies.append(r["elapsed_ms"])
        c = by_cat[r["category"]]
        c["total"] += 1
        if r["expected"] == "must_alert":
            c["must_alert"] += 1
            c["caught" if r["passed"] else "missed"] += 1
        elif r["expected"] == "must_not_alert":
            c["must_not_alert"] += 1
            c["quiet" if r["passed"] else "false_alarms"] += 1
        elif r["expected"] == "must_flag_unknown":
            c["unknown_total"] += 1
            c["unknown_caught" if r["passed"] else "unknown_missed"] += 1

    tot_must = sum(c["must_alert"] for c in by_cat.values())
    tot_caught = sum(c["caught"] for c in by_cat.values())
    tot_missed = sum(c["missed"] for c in by_cat.values())
    tot_quiet_exp = sum(c["must_not_alert"] for c in by_cat.values())
    tot_fa = sum(c["false_alarms"] for c in by_cat.values())
    tot_unk = sum(c["unknown_total"] for c in by_cat.values())
    tot_unk_caught = sum(c["unknown_caught"] for c in by_cat.values())

    recall_pct = round((tot_caught / tot_must) * 100.0, 1) if tot_must else 100.0
    p50 = _percentile(latencies, 50)
    p95 = _percentile(latencies, 95)
    pmax = round(max(latencies), 2) if latencies else 0.0

    return {
        "mode": mode,
        "kb_version": kb.version,
        "summary": {
            "scenarios": len(results),
            "must_alert": tot_must,
            "caught": tot_caught,
            "missed": tot_missed,
            "recall_pct": recall_pct,
            "must_not_alert": tot_quiet_exp,
            "false_alarms": tot_fa,
            "unknown_total": tot_unk,
            "unknown_caught": tot_unk_caught,
            "latency_p50_ms": p50,
            "latency_p95_ms": p95,
            "latency_max_ms": pmax,
            "gates": {
                "recall_ge_95": recall_pct >= 95.0,
                "zero_false_alarms": tot_fa == 0,
                "latency_p95_lt_300ms": p95 < 300.0,
            },
        },
        "by_category": dict(by_cat),
        "results": results,
    }


def run_scorecard(scenarios_path: Path = None, baseline_only: bool = False, use_db: bool = False, strict_provenance: bool = False) -> dict:
    scenarios = load_scenarios(scenarios_path, baseline_only=baseline_only)
    if use_db:
        from utils.database import get_db_connection
        conn = get_db_connection()
        try:
            cur = conn.cursor()
            kb_live = knowledge._load(cur, "db-live", statuses=("approved",))
            kb_preview = knowledge._load(cur, "db-preview", statuses=("approved", "draft"))
            live_rep = run_mode(cur, kb_live, scenarios, "live")
            preview_rep = run_mode(cur, kb_preview, scenarios, "preview")
        finally:
            conn.close()
    else:
        cur = _NullCursor()
        kb_live = load_kb_from_csv(mode="live", allow_unsourced=False)
        kb_preview = load_kb_from_csv(mode="preview", allow_unsourced=not strict_provenance)
        live_rep = run_mode(cur, kb_live, scenarios, "live")
        preview_rep = run_mode(cur, kb_preview, scenarios, "preview")

    return {"live": live_rep, "preview": preview_rep}


def format_markdown(report: dict) -> str:
    lines = ["# SmartRx Clinical Safety Scorecard", ""]
    for key in ("live", "preview"):
        rep = report[key]
        s = rep["summary"]
        lines.append(f"## Mode: `{key}` (`{rep['kb_version']}`)")
        lines.append(
            f"- **Must-alert caught**: {s['caught']}/{s['must_alert']} ({s['recall_pct']}%) | "
            f"**Missed**: {s['missed']} | **False alarms**: {s['false_alarms']}/{s['must_not_alert']} | "
            f"**Unknown flagged**: {s['unknown_caught']}/{s['unknown_total']} | "
            f"**Latency p50/p95/max**: {s['latency_p50_ms']} / {s['latency_p95_ms']} / {s['latency_max_ms']} ms"
        )
        lines.append("")
        lines.append("| Category | Total | Must-Alert Caught | Missed | False Alarms | Unknown Flagged |")
        lines.append("|---|---:|---:|---:|---:|---:|")
        for cat, c in sorted(rep["by_category"].items()):
            lines.append(
                f"| {cat} | {c['total']} | {c['caught']}/{c['must_alert']} | {c['missed']} | "
                f"{c['false_alarms']}/{c['must_not_alert']} | {c['unknown_caught']}/{c['unknown_total']} |"
            )
        missed = [r for r in rep["results"] if not r["passed"]]
        if missed:
            lines.append("")
            lines.append("**Gaps / Failures:**")
            for r in missed:
                lines.append(f"- `{r['id']}` ({r['category']}, {r['expected']} -> {r['outcome']}): {r['title']}")
        lines.append("")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="Run the SmartRx Phase 2 clinical safety scorecard.")
    parser.add_argument("--scenarios", type=Path, default=DEFAULT_SCENARIOS_PATH, help="Path to scenarios JSON file")
    parser.add_argument("--baseline-20", action="store_true", help="Run only the 20 baseline scenarios")
    parser.add_argument("--db", action="store_true", help="Evaluate against PostgreSQL instead of staged CSVs")
    parser.add_argument("--strict-provenance", action="store_true", help="Exclude unsourced rows in preview mode")
    parser.add_argument("--json", action="store_true", help="Print full JSON report")
    parser.add_argument("--markdown", type=Path, help="Write Markdown report to file")
    parser.add_argument("--strict", action="store_true", help="Exit non-zero if preview recall < 95%% or false alarms > 0 or p95 >= 300ms")
    args = parser.parse_args()

    report = run_scorecard(
        scenarios_path=args.scenarios,
        baseline_only=args.baseline_20,
        use_db=args.db,
        strict_provenance=args.strict_provenance,
    )
    if args.markdown:
        args.markdown.write_text(format_markdown(report), encoding="utf-8")
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(format_markdown(report))

    if args.strict:
        g = report["preview"]["summary"]["gates"]
        if not (g["recall_ge_95"] and g["zero_false_alarms"] and g["latency_p95_lt_300ms"]):
            sys.exit(1)


if __name__ == "__main__":
    main()
