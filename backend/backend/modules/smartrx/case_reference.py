"""The SmartRx dataset, cut down to what one case needs, as numbered facts the AI review must cite.

The model is not trusted to remember pharmacology. For each prescribed medicine this gathers what the approved dataset says (clinical
rules, liver rules, pregnancy and breast-feeding risks, prescribing cascades, interactions between the prescribed medicines, the
guideline's first-line / alternative / avoid list for the diagnosis) and gives every line an id such as `rule:41`. The review has to cite
those ids for anything it takes from the dataset; ids it invents are dropped, and anything left uncited is shown as the model's own view.
"""
from . import knowledge_service, resolver as resolver_mod
from . import treatment as treatment_mod

MAX_FACTS = 50
PER_MEDICINE = 8


def _clip(text, n=240):
    return " ".join(str(text or "").split())[:n]


def _source(row):
    if row.get("source_id"):
        return f"{row['source_id']}, p.{row['source_page']}" if row.get("source_page") else str(row["source_id"])
    return _clip(row.get("source"), 80) or None


def gather(cur, kb, medicines, diagnosis, patient=None):
    """Returns (facts, resolved): facts is a list of {id, kind, medicine, text, severity, source}; resolved maps each medicine to its ingredients."""
    patient = patient or {}
    facts, seen = [], set()
    resolved = {}

    def add(fid, kind, medicine, text, severity=None, source=None, status=None):
        if fid in seen or len(facts) >= MAX_FACTS:
            return
        seen.add(fid)
        facts.append({"id": fid, "kind": kind, "medicine": medicine, "text": _clip(text), "severity": severity, "source": source,
                      "status": status or "approved", "source_version": None})

    by_moiety = {}
    for item in medicines:
        name = str(item.get("medicine") or "").strip()
        if not name:
            continue
        moieties = set()
        ident = None
        try:
            res = resolver_mod.resolve(cur, kb, name, item.get("strength"), allow_fuzzy=False)
            moieties = set(res.moieties or [])
        except Exception:  # noqa: BLE001
            moieties = set()
        try:
            ident = knowledge_service.resolve_medicine_identity(cur, kb, name, strength_hint=item.get("strength"), allow_fuzzy=True)
            if not moieties and ident.moieties:
                moieties = set(ident.moieties)
        except Exception:  # noqa: BLE001
            ident = None

        if moieties:
            resolved[name] = sorted(kb.moiety_label(m) for m in moieties)
        elif ident and ident.ingredients:
            resolved[name] = ident.ingredients
        else:
            resolved[name] = []

        if ident and ident.nlem_entries:
            ne = ident.nlem_entries[0]
            add(f"nlem:{name.lower()}", "nlem_reference", name, f"Listed on India NLEM 2022 ({ne['category']}, {ne['form_strength']}).", None, "NLEM 2022 (India)", "reference_only")
        if ident and (ident.rxcui or ident.atc_codes):
            add(f"medi:{name.lower()}", "terminology_reference", name, f"Standard identity: {ident.generic_name or name} (RxCUI {ident.rxcui or '—'}, ATC {', '.join(ident.atc_codes) or '—'}).", None, "RxNorm / MEDI Reference", "reference_only")

        for m in moieties:
            by_moiety.setdefault(m, []).append(name)

    pregnant, lactating = bool(patient.get("pregnant")), bool(patient.get("lactating"))
    conditions = " ".join(str(c).lower() for c in (patient.get("conditions") or []))
    for name in {n for names in by_moiety.values() for n in names}:
        mine = {m for m, names in by_moiety.items() if name in names}
        count = 0
        for rule in kb.rules:
            if count >= PER_MEDICINE:
                break
            if rule["moieties"] & mine and rule.get("message"):
                add(f"rule:{rule['id']}", "clinical_rule", name, f"{str(rule.get('category') or '').replace('_', ' ')} ({rule.get('parameter')}): {rule['message']}", rule.get("severity"), _source(rule), rule.get("status"))
                count += 1
        for m in mine:
            for rule in kb.hepatic_rules.get(m, [])[:3]:
                add(f"hepatic:{rule['id']}", "liver_rule", name, f"{str(rule.get('condition') or '').replace('_', ' ')}: {rule['message']}", rule.get("severity"), _source(rule), rule.get("status"))
        for risk in kb.repro:
            if risk["moieties"] & mine and ((pregnant or lactating) or str(risk.get("context") or "").lower() not in ("pregnancy", "lactation", "breastfeeding")):
                add(f"repro:{risk['id']}", "reproductive_risk", name, f"{risk.get('context')}: {risk['message']}", risk.get("severity"), _source(risk), risk.get("status"))
        for cascade in kb.cascades:
            if cascade["triggers"] & mine:
                add(f"cascade:{cascade['id']}", "side_effect_cascade", name, f"{name} can cause {cascade['adverse_effect']}; {cascade['message']}", cascade.get("severity"), _source(cascade), cascade.get("status"))
        for code, rules in kb.baseline_rules.items():
            for rule in rules:
                if rule["moieties"] & mine and (code.replace("_", " ") in conditions or str(rule.get("condition_name") or "").lower() in conditions):
                    add(f"baseline:{rule['id']}", "existing_condition", name, f"{rule.get('condition_name')}: {rule['message']}", rule.get("severity"), _source(rule), rule.get("status"))

    # class membership (a class-wide problem, such as NSAIDs and the kidney, is only visible when the class is known), dose limits and policy
    allergy_text = " ".join(str(a).lower() for a in (patient.get("allergies") or []))
    for m, names in by_moiety.items():
        label = names[0]
        for code in sorted(kb.moiety_classes.get(m, set())):
            cls = kb.classes.get(code)
            if cls:
                add(f"class:{code}", "drug_class", label, f"{kb.moiety_label(m)} belongs to the class: {cls['name']}.", None, None, cls.get("status"))
        for limit in kb.dose_limits.get(m, [])[:2]:
            bits = [f"{limit[k]:g} {unit}" for k, unit in (("max_single_mg", "mg per dose"), ("max_daily_mg", "mg per day"), ("max_mg_per_kg_day", "mg/kg per day")) if limit.get(k)]
            if bits:
                add(f"dose:{m}:{limit.get('population') or 'all'}", "dose_limit", label, f"Maximum {', '.join(bits)} ({limit.get('population') or 'general'}). {limit.get('note') or ''}", None, _source(limit), limit.get("status"))
        policy = kb.policy.get(m)
        if policy:
            add(f"policy:{m}", "antibiotic_policy", label, f"Antibiotic policy: {policy.get('tier')}. {policy.get('message') or ''}", None, _source(policy), policy.get("status"))
    for x in kb.cross:
        target = kb.classes.get(x["to_class"])
        source_class = kb.classes.get(x["from_class"])
        if target and source_class and (target["members"] & set(by_moiety)) and (source_class["name"].lower() in allergy_text or x["from_class"].lower().replace("_", " ") in allergy_text):
            names = sorted({n for m in target["members"] & set(by_moiety) for n in by_moiety[m]})
            add(f"cross:{x['from_class']}:{x['to_class']}", "cross_reactivity", " + ".join(names), x.get("message"), x.get("severity"), _source(x), x.get("status"))

    # interactions between two prescribed medicines
    for idx in {i for m in by_moiety for i in kb.ix_by_moiety.get(m, [])}:
        ix = kb.interactions[idx]
        a_names = {n for m in ix["a"] & set(by_moiety) for n in by_moiety[m]}
        b_names = {n for m in ix["b"] & set(by_moiety) for n in by_moiety[m]}
        if a_names and b_names and a_names != b_names:
            add(f"interaction:{ix['id']}", "interaction", " + ".join(sorted(a_names | b_names)), ix.get("message") or ix.get("mechanism"), ix.get("severity"), _source(ix), ix.get("status"))

    # what the guideline says for this diagnosis
    if (diagnosis or "").strip():
        for option in treatment_mod.match_options(kb, diagnosis, limit=20):
            add(f"treatment:{option['id']}", "guideline_option", option["drug"], f"For {option['diagnosis']}: {option['drug']} is {str(option['role']).replace('_', ' ')}. {option.get('note') or ''}", None, _source(option), option.get("status"))
    return facts, resolved


def as_prompt_block(facts):
    if not facts:
        return "REFERENCE DATA: none found in the SmartRx dataset for these medicines and this diagnosis."
    from .case_review import sanitize

    lines = [f"[{f['id']}] ({f['kind']}{', ' + f['medicine'] if f['medicine'] else ''}{', ' + f['severity'] if f['severity'] else ''}"
             f"{', DRAFT, not yet clinician-approved' if f['status'] == 'draft' else ''}{', reference text from a guideline, not an approved rule' if f['status'] == 'reference_passage' else ''}) "
             f"{sanitize(f['text'], 500)}" for f in facts]
    return "REFERENCE DATA (the hospital's SmartRx dataset; lines marked DRAFT are not yet clinician-approved; cite the [id] of anything you use):\n" + "\n".join(lines)


def passage_facts(passages, limit=8):
    """Guideline passages as numbered facts. They are reference text, not approved rules: status `reference_passage`, so they can back a
    concern after the claim check, but never praise."""
    facts = []
    for item in (passages or {}).get("items", [])[:limit]:
        facts.append({"id": item["evidence_id"], "kind": "guideline_passage", "medicine": item.get("medicine") or "", "text": _clip(item["passage_text"], 420),
                      "severity": None, "source": f"{item['source_name']} (version {item['source_version']}), p.{item['source_page']}",
                      "status": "reference_passage", "source_version": item["source_version"]})
    return facts
