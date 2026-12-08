"""Phase 2 safety checks: interactions, dose limits, pregnancy/lactation, antibiotic policy, formulary.

Each function returns alerts only; none can block. Anything that could not be evaluated is reported through the
``notes`` collector so the response says what was NOT checked.
"""
import hashlib
import re

from . import dosing
from .textnorm import normalize_text
from .knowledge import KnowledgeBase

_RANK = {"critical": 0, "warning": 1, "info": 2}


def _p(d):
    """Knowledge-status and provenance fields for an alert built from knowledge row `d`."""
    ref = d["source_id"] + (f", p.{d['source_page']}" if d.get("source_page") else "") if d.get("source_id") else None
    return {"knowledge_status": d["status"], "provenance": d.get("provenance"), "source_ref": ref,
            "source_jurisdiction": d.get("jurisdiction")}


def _alert(aid, check, severity, title, message, recommendation, source, drug_name, status="approved", **extra):
    a = {"id": aid, "check": check, "drug_name": drug_name, "severity": severity, "is_blocking": False, "title": title,
         "message": message, "recommendation": recommendation, "source": source, "knowledge_status": status}
    a.update(extra)
    return a


# ---- interactions ---------------------------------------------------------------------------------------

def interactions(kb: KnowledgeBase, lines, current):
    """lines: [(index, name, moieties)] for this prescription; current: [(label, name, moieties, source)]."""
    alerts, best = [], {}
    pools = [(("rx", i), name, ing, "this prescription") for i, name, ing in lines] + \
            [(("cm", k), name, ing, src) for k, (name, ing, src) in enumerate(current)]
    for x in range(len(pools)):
        for y in range(x + 1, len(pools)):
            (kx, nx, ix, sx), (ky, ny, iy, sy) = pools[x], pools[y]
            if kx[0] == "cm" and ky[0] == "cm":
                continue  # existing-vs-existing is not this prescription's problem
            cand = set()
            for m in ix:
                cand.update(kb.ix_by_moiety.get(m, ()))
            for idx in cand:
                it = kb.interactions[idx]
                if (it["a"] & ix and it["b"] & iy) or (it["a"] & iy and it["b"] & ix):
                    hit_a = it["a"] & (ix if it["a"] & ix else iy)
                    hit_b = it["b"] & (iy if it["a"] & ix else ix)
                    key = (kx, ky)
                    rank = (_RANK[it["severity"]], 0 if it["evidence"] == "curated" else 1)
                    if key not in best or rank < best[key][0]:
                        best[key] = (rank, it, hit_a, hit_b, nx, ny, sx, sy)
    for (kx, ky), (_, it, hit_a, hit_b, nx, ny, sx, sy) in best.items():
        names = lambda hits: " / ".join(sorted(kb.moiety_label(m) for m in hits))  # noqa: E731
        pair = f"{names(hit_a)} + {names(hit_b)}"
        where = ""
        other = sy if kx[0] == "rx" else sx
        if other != "this prescription":
            where = f" ('{ny if kx[0] == 'rx' else nx}' is a {other}.)"
        if it["evidence"] == "label_text":
            alerts.append(_alert(f"interaction-{kx[0]}{kx[1]}-{ky[0]}{ky[1]}", "interaction", "info",
                                 f"Label-Reported Interaction (unreviewed): {pair}",
                                 f"{it['message']} Label text: “{it['excerpt']}”{where}", it["recommendation"] or "", it["source"],
                                 f"{nx}, {ny}", **_p(it), evidence="label_text"))
        else:
            mech = f" Mechanism: {it['mechanism']}." if it["mechanism"] else ""
            alerts.append(_alert(f"interaction-{kx[0]}{kx[1]}-{ky[0]}{ky[1]}", "interaction", it["severity"],
                                 f"Drug Interaction: {pair}", it["message"] + mech + where, it["recommendation"] or "",
                                 it["source"], f"{nx}, {ny}", **_p(it), evidence="curated"))
    return alerts


# ---- dose limits ----------------------------------------------------------------------------------------

def _product_confirmed(res):
    """True only when the catalogue product is certainly the one prescribed: an exact name match, or every strength the doctor typed
    appears in the matched product's name. "Augmentin 625" matching the 250 + 125 product by brand prefix is NOT confirmed, and its
    strengths must not be used: they would understate the dose."""
    if not res.matched or res.ambiguous or not res.brand:
        return False
    if res.method == "brand_exact":
        return True
    compact = normalize_text(res.brand).replace(" ", "")
    return bool(res.strengths) and all(x in compact for x in res.strengths)


def _units_per_day(item, res):
    """Tablets (or other units) per day for a combination product, or None. The dose may not be written in mg: that cannot be split."""
    if dosing.mg_per_unit(item.get("dosage")) is not None:
        return None
    est = dosing.estimate("1 mg", item.get("dosage"), item.get("frequency"), ())
    return est.daily_mg


def _combined_daily(kb: KnowledgeBase, ctx, lines, notes, already):
    """One ingredient on several lines (two paracetamol products, or paracetamol plus a paracetamol combination): the daily doses add up.

    A combination product counts only when every ingredient's strength can be read from its catalogue name with certainty;
    otherwise it is reported as not summed. Nothing is guessed.
    """
    if ctx.age_years is None:
        return []
    pop = "child" if ctx.age_years < 18 else "adult"
    contributions = {}      # moiety -> [(line name, daily mg or None, is_combination)]
    for idx, item, res, ing in lines:
        if not ing:
            continue
        if len(ing) == 1:
            est = dosing.estimate(item.get("strength"), item.get("dosage"), item.get("frequency"), res.strengths)
            contributions.setdefault(next(iter(ing)), []).append((item["name"], est.daily_mg, False))
            continue
        labels = {m: kb.moiety_label(m) for m in ing}
        if not any(kb.dose_limits.get(m) for m in ing):
            continue
        strengths = dosing.ingredient_strengths_mg(res.generic, labels.values()) if _product_confirmed(res) else None
        per_day = _units_per_day(item, res) if strengths else None
        for m, label in labels.items():
            if strengths and per_day is not None and label.lower() in strengths:
                contributions.setdefault(m, []).append((item["name"], strengths[label.lower()] * per_day, True))
            else:
                contributions.setdefault(m, []).append((item["name"], None, True))
    out = []
    for m, group in contributions.items():
        limits = [l for l in (kb.dose_limits.get(m) or []) if l["population"] == pop and l["max_daily_mg"] is not None]
        if not limits:
            continue
        label = kb.moiety_label(m)
        has_combo = any(c for _, _, c in group)
        if len(group) < 2 and not has_combo:
            continue
        missing = [n for n, mg, _ in group if mg is None]
        if missing:
            notes.add(f"{label}: combined daily dose not checked ({', '.join(sorted(set(missing)))}: exact product, strength or dose could not be confirmed for this ingredient)")
            continue
        if len(group) < 2 and not any(c for _, _, c in group):
            continue
        total = sum(mg for _, mg, _ in group)
        for l in limits:
            if total > l["max_daily_mg"] + 1e-9 and m not in already:
                names = ", ".join(n for n, _, _ in group)
                out.append(_alert(f"dose-combined-{m}", "dose", "critical" if total / l["max_daily_mg"] >= 2 else "warning",
                                  f"Combined Daily Dose Above Usual Maximum: {label}",
                                  f"{len(group)} line(s) contain {label} ({names}); together about {total:g} mg/day, above the usual maximum of {l['max_daily_mg']:g} mg/day. {l['note'] or ''}".strip(),
                                  "Keep one product, or reduce the doses so the total stays within the maximum.", l["source"], names, **_p(l),
                                  estimated_mg=total, limit_mg=l["max_daily_mg"]))
    return out


def dose_limits(kb: KnowledgeBase, ctx, lines, notes):
    alerts = []
    child = ctx.age_years is not None and ctx.age_years < 18
    for idx, item, res, ing in lines:
        if len(ing) != 1:
            continue  # combination products: the strength cannot be attributed to one ingredient
        m = next(iter(ing))
        limits = kb.dose_limits.get(m)
        if not limits:
            continue
        name, label = item["name"], kb.moiety_label(m)
        est = dosing.estimate(item.get("strength"), item.get("dosage"), item.get("frequency"), res.strengths)
        if est.single_mg is None:
            notes.add(f"{name}: dose not checked (no usable strength/dose)")
            if est.doses_per_week is None:
                continue  # the weekly-frequency limit below still runs when a frequency was given
        if ctx.age_years is None:
            notes.add(f"{name}: dose not checked (patient age unknown)")
            continue
        pop = "child" if child else "adult"
        lim = [l for l in limits if l["population"] == pop]
        if not lim:
            notes.add(f"{name}: no {pop} dose limit on file for {label}")
            continue
        for l in lim:
            ass = f" (assumed: {'; '.join(est.assumptions)})" if est.assumptions else ""
            if l["max_doses_per_week"] is not None and est.doses_per_week is not None and est.doses_per_week > l["max_doses_per_week"] + 1e-9:
                alerts.append(_alert(f"dose-week-{idx}", "dose", "critical", f"Dosing Frequency Error: {label}",
                                     f"{label} is prescribed {est.doses_per_week:g} times per week; the limit for this indication is {l['max_doses_per_week']:g} per week. {l['note'] or ''}".strip(),
                                     "Confirm the intended frequency before signing.", l["source"], name, **_p(l), limit=l["max_doses_per_week"]))
            if l["max_single_mg"] is not None and est.single_mg is not None and est.single_mg > l["max_single_mg"] + 1e-9:
                over = est.single_mg / l["max_single_mg"]
                alerts.append(_alert(f"dose-single-{idx}", "dose", "critical" if over >= 2 else "warning", f"Single Dose Above Usual Maximum: {label}",
                                     f"{est.single_mg:g} mg per dose exceeds the usual maximum single dose of {l['max_single_mg']:g} mg.{ass} {l['note'] or ''}".strip(),
                                     "Check the strength and number of units, or document the clinical reason.", l["source"], name,
                                     **_p(l), estimated_mg=est.single_mg, limit_mg=l["max_single_mg"]))
            if l["max_daily_mg"] is not None and est.daily_mg is not None and est.daily_mg > l["max_daily_mg"] + 1e-9:
                over = est.daily_mg / l["max_daily_mg"]
                alerts.append(_alert(f"dose-daily-{idx}", "dose", "critical" if over >= 2 else "warning", f"Daily Dose Above Usual Maximum: {label}",
                                     f"Estimated {est.daily_mg:g} mg/day exceeds the usual maximum of {l['max_daily_mg']:g} mg/day.{ass} {l['note'] or ''}".strip(),
                                     "Reduce the dose or frequency, or document the clinical reason. Other products containing the same ingredient add to this total.",
                                     l["source"], name, **_p(l), estimated_mg=est.daily_mg, limit_mg=l["max_daily_mg"]))
            if l["max_mg_per_kg_day"] is not None and est.daily_mg is not None:
                if not ctx.weight_kg:
                    notes.add(f"{name}: weight-based dose not checked (weight missing)")
                else:
                    per_kg = est.daily_mg / ctx.weight_kg
                    if per_kg > l["max_mg_per_kg_day"] + 1e-9:
                        alerts.append(_alert(f"dose-kg-{idx}", "dose", "critical" if per_kg / l["max_mg_per_kg_day"] >= 2 else "warning",
                                             f"Weight-Based Dose Above Maximum: {label}",
                                             f"Estimated {per_kg:.1f} mg/kg/day for {ctx.weight_kg:g} kg exceeds the usual maximum of {l['max_mg_per_kg_day']:g} mg/kg/day.{ass}",
                                             "Recalculate the dose for the child's weight.", l["source"], name, **_p(l),
                                             estimated_mg_per_kg=round(per_kg, 1), limit_mg_per_kg=l["max_mg_per_kg_day"]))
    already = {next(iter(l[3])) for l in lines if len(l[3]) == 1 and any(a["id"] == f"dose-daily-{l[0]}" for a in alerts)}
    alerts.extend(_combined_daily(kb, ctx, lines, notes, already))
    return alerts


# ---- pregnancy / lactation ------------------------------------------------------------------------------

def reproductive(kb: KnowledgeBase, ctx, lines, existing_pregnancy_items, notes):
    alerts = []
    contexts = []
    if ctx.pregnant:
        contexts.append("pregnancy")
    if ctx.lactating:
        contexts.append("lactation")
    childbearing_unknown = ctx.sex == "female" and ctx.pregnant is None and ctx.age_years is not None and 12 <= ctx.age_years <= 50
    unknown_flagged = set()
    for idx, item, res, ing in lines:
        for r in kb.repro:
            if not (r["moieties"] & ing):
                continue
            if r["context"] in contexts:
                if r["context"] == "pregnancy" and idx in existing_pregnancy_items:
                    continue  # a specific rule already covers this drug
                title = "Pregnancy Safety Alert" if r["context"] == "pregnancy" else "Breastfeeding Safety Alert"
                alerts.append(_alert(f"repro-{r['id']}-{idx}", r["context"], r["severity"], f"{title}: {r['label']}", r["message"],
                                     r["recommendation"] or "", r["source"], item["name"], **_p(r)))
            elif r["context"] == "pregnancy" and childbearing_unknown and r["severity"] == "critical" and idx not in unknown_flagged:
                unknown_flagged.add(idx)
                alerts.append(_alert(f"repro-unknown-{idx}", "pregnancy", "info", "Pregnancy Status Not Recorded",
                                     f"'{item['name']}' is harmful in pregnancy and the patient may be of childbearing age, but pregnancy status is not recorded.",
                                     "Confirm pregnancy status before prescribing.", r["source"], item["name"], **_p(r)))
                notes.add(f"{item['name']}: pregnancy status unknown")
    return alerts


# ---- liver impairment -----------------------------------------------------------------------------------

LIVER_LABEL = {"none": "no known liver disease", "a": "Child-Pugh A (mild)", "b": "Child-Pugh B (moderate)", "c": "Child-Pugh C (severe)"}


def liver_condition_met(condition, ctx):
    """Does what the prescriber entered satisfy a rule's condition? Nothing is inferred from anything that was not entered."""
    cls = ctx.liver_class
    impaired = cls in ("a", "b", "c")
    if condition == "any_impairment":
        return impaired or ctx.raised_enzymes is True
    if condition == "moderate_or_severe":
        return cls in ("b", "c")
    if condition == "severe":
        return cls == "c"
    if condition == "raised_enzymes":
        return ctx.raised_enzymes is True
    return False


def describe_liver(ctx):
    parts = [LIVER_LABEL[ctx.liver_class]] if ctx.liver_class in LIVER_LABEL else []
    if ctx.raised_enzymes is True:
        parts.append("liver enzymes above 3x normal")
    return "; ".join(parts) or "not entered"


def hepatic(kb: KnowledgeBase, ctx, lines, notes):
    """Approved liver rules against the liver status the prescriber entered. If it was not entered the rule is not applied and that is said."""
    alerts, seen = [], set()
    known = ctx.liver_class is not None or ctx.raised_enzymes is not None
    for idx, item, res, ing in lines:
        for m in sorted(ing):
            for r in kb.hepatic_rules.get(m, []):
                if not known:
                    notes.add(f"{item['name']}: a liver rule exists but liver status was not entered, so it was not applied")
                    continue
                if (r["id"], idx) in seen or not liver_condition_met(r["condition"], ctx):
                    continue
                seen.add((r["id"], idx))
                label = kb.moiety_label(m)
                alerts.append(_alert(f"hepatic-{r['id']}-{idx}", "hepatic", r["severity"], f"Liver Safety Alert: {label}",
                                     f"{r['message']} (liver status entered: {describe_liver(ctx)})", r["recommendation"] or "", r["source"], item["name"],
                                     condition=r["condition"], **_p(r)))
    return alerts


# ---- antibiotic stewardship policy + hospital formulary -------------------------------------------------

def policy_and_formulary(cur, kb: KnowledgeBase, hospital_id, lines, stewardship_items):
    alerts = []
    moieties = sorted({m for _, _, _, ing in lines for m in ing})
    if not moieties:
        return alerts
    hospital_policy, formulary = {}, {}
    cur.execute("""SELECT moiety_identifier, tier, restricted_to, requires_justification, message, source, status
                   FROM smartrx.antibiotic_policy WHERE hospital_id = %s AND moiety_identifier = ANY(%s)""", (hospital_id, moieties))
    for m, tier, restricted_to, needs, message, source, status in cur.fetchall():
        hospital_policy[m] = {"tier": tier, "restricted_to": restricted_to, "requires_justification": needs, "message": message,
                              "source": source or "Hospital antibiotic policy", "status": status}
    cur.execute("""SELECT moiety_identifier, status, note, alternative FROM smartrx.hospital_formulary
                   WHERE hospital_id = %s AND moiety_identifier = ANY(%s)""", (hospital_id, moieties))
    for m, status, note, alt in cur.fetchall():
        formulary[m] = (status, note, alt)

    for idx, item, res, ing in lines:
        name = item["name"]
        for m in sorted(ing):
            pol = hospital_policy.get(m) or kb.policy.get(m)
            if pol and pol["tier"] == "reserve" and idx not in stewardship_items:
                where = f" Restricted to: {pol['restricted_to']}." if pol["restricted_to"] else ""
                just = " A documented justification is required." if pol["requires_justification"] else ""
                alerts.append(_alert(f"policy-{m}-{idx}", "stewardship", "warning", f"Reserve Antibiotic: {kb.moiety_label(m)}",
                                     (pol["message"] or f"{kb.moiety_label(m)} is a Reserve-tier antibiotic.") + where + just,
                                     "Confirm indication and culture/sensitivity support, or choose an Access/Watch alternative.",
                                     pol["source"] or "Antibiotic stewardship policy", name, **_p(pol), tier=pol["tier"]))
            f = formulary.get(m)
            if f and f[0] in ("non_formulary", "restricted"):
                status, note, alt = f
                alerts.append(_alert(f"formulary-{m}-{idx}", "formulary", "info" if status == "non_formulary" else "warning",
                                     ("Non-Formulary Medicine" if status == "non_formulary" else "Restricted Formulary Medicine") + f": {kb.moiety_label(m)}",
                                     (note or f"{kb.moiety_label(m)} is {'not on' if status == 'non_formulary' else 'restricted in'} this hospital's formulary."),
                                     (f"Consider: {alt}" if alt else "Check availability or approval requirements with the pharmacy."),
                                     "Hospital formulary", name))
    return alerts


# ---- same-class duplicate therapy (UC-1.2) --------------------------------------------------------------

def _classes_for_moieties(kb: KnowledgeBase, moieties):
    out = set()
    for m in moieties:
        out.update(kb.moiety_classes.get(m, ()))
    return out


def same_class_duplicates(kb: KnowledgeBase, lines, current):
    """Alert only for drug classes explicitly marked by a clinician (alert_on_duplicate = True).

    Skips pairs that already share an exact active moiety (those are caught by duplicate-therapy checks).
    """
    alerts = []
    pools = [(("rx", i), it["name"], ing, "this prescription") for i, it, _, ing in lines if ing] + \
            [(("cm", k), name, ing, src) for k, (name, ing, src) in enumerate(current) if ing]
    seen = set()
    for x in range(len(pools)):
        kx, nx, ix, sx = pools[x]
        cx = _classes_for_moieties(kb, ix)
        if not cx:
            continue
        for y in range(x + 1, len(pools)):
            ky, ny, iy, sy = pools[y]
            if kx[0] == "cm" and ky[0] == "cm":
                continue
            if ix & iy:
                continue  # same exact ingredient is already handled by duplicate-therapy checks
            cy = _classes_for_moieties(kb, iy)
            shared = sorted(c for c in (cx & cy) if kb.classes.get(c, {}).get("alert_on_duplicate"))
            for code in shared:
                dedup_key = (kx, ky, code)
                if dedup_key in seen:
                    continue
                seen.add(dedup_key)
                cls = kb.classes[code]
                other = sy if kx[0] == "rx" else sx
                where = f" ('{ny if kx[0] == 'rx' else nx}' is a {other}.)" if other != "this prescription" else ""
                note = f" {cls['duplicate_note']}" if cls.get("duplicate_note") else ""
                alerts.append(_alert(
                    f"same-class-{kx[0]}{kx[1]}-{ky[0]}{ky[1]}-{code}",
                    "same_class_duplicate",
                    cls.get("duplicate_severity") or "warning",
                    f"Same-Class Duplicate: {cls['name']}",
                    f"'{nx}' and '{ny}' both belong to the {cls['name']} drug class.{where}{note}",
                    "Review whether dual therapy in this class is intentional; discontinue one agent to avoid additive toxicity.",
                    "SmartRx Hospital Formulary & Class Policy",
                    f"{nx}, {ny}",
                    status=cls.get("status", "approved"),
                    drug_class=code,
                ))
    return alerts


# ---- prescribing cascades (UC-2.1) & congenital / baseline conditions (UC-7) ---------------------------

def _significant_words(text):
    words = {w for w in re.findall(r"[a-z]{4,}", (text or "").lower())}
    return words | {w[:-1] for w in words if w.endswith("s")}


def symptom_fits(symptom, effect):
    """True when the patient's words share at least half of the significant words of the reviewed adverse-effect wording.

    Word overlap only: a different word for the same thing ("swollen ankles" for "pedal edema") is not recognised, and the
    check never claims more than it matched.
    """
    effect_words = _significant_words(effect)
    if not effect_words:
        return False
    base = {w for w in effect_words if not w.endswith("s") or w[:-1] not in effect_words}
    return len(base & _significant_words(symptom)) >= max(1, (len(base) + 1) // 2)


def prescribing_cascades(kb: KnowledgeBase, lines, current, symptoms=()):
    """Flag when a newly prescribed drug is commonly used to treat an adverse effect of an active or co-prescribed drug."""
    alerts, seen = [], set()
    active_sources = [(name, ing, src) for name, ing, src in current if ing] + \
                     [(it["name"], ing, "this prescription") for _, it, _, ing in lines if ing]
    for idx, it, _, c_ing in lines:
        if not c_ing:
            continue
        for rule in kb.cascades:
            if not (rule["cascades"] & c_ing):
                continue
            for t_name, t_ing, t_src in active_sources:
                if t_name.strip().lower() == it["name"].strip().lower() and t_src == "this prescription":
                    continue
                if rule["triggers"] & t_ing:
                    key = (idx, rule["id"], t_name.lower())
                    if key in seen:
                        continue
                    seen.add(key)
                    where = f" ({t_src})" if t_src != "this prescription" else ""
                    reported = next((x for x in symptoms if symptom_fits(x, rule["adverse_effect"])), None)
                    fits = f" The patient reports '{reported}', which fits." if reported else ""
                    alerts.append(_alert(
                        f"cascade-{rule['id']}-{idx}",
                        "prescribing_cascade",
                        rule["severity"],
                        f"Possible Prescribing Cascade: {it['name']} for {rule['adverse_effect']}",
                        f"'{it['name']}' may be treating {rule['adverse_effect']} caused by '{t_name}'{where}. {fits} {rule['message']}".replace("  ", " ").strip(),
                        rule["recommendation"] or f"Consider adjusting or replacing '{t_name}' instead of adding '{it['name']}'.",
                        rule["source"] or "SmartRx Prescribing Cascade Rules",
                        f"{it['name']}, {t_name}",
                        **_p(rule),
                        symptom_reported=bool(reported),
                    ))
    return alerts


def drug_side_effect_review(kb: KnowledgeBase, lines, current, symptoms):
    """A symptom the patient reports fits a known side effect of a medicine they take: look at the cause before adding a treatment."""
    if not symptoms:
        return []
    alerts, seen = [], set()
    taken = [(name, ing, src) for name, ing, src in current if ing] + [(it["name"], ing, "this prescription") for _, it, _, ing in lines if ing]
    for rule in kb.cascades:
        for symptom in symptoms:
            if not symptom_fits(symptom, rule["adverse_effect"]):
                continue
            for t_name, t_ing, t_src in taken:
                key = (rule["id"], t_name.lower(), symptom)
                if rule["triggers"] & t_ing and key not in seen:
                    seen.add(key)
                    where = f" ({t_src})" if t_src != "this prescription" else ""
                    alerts.append(_alert(
                        f"side-effect-{rule['id']}-{hashlib.sha1(repr(key).encode()).hexdigest()[:8]}", "prescribing_cascade", "info",
                        f"Could '{symptom}' Be A Side Effect Of {t_name}?",
                        f"The patient reports '{symptom}'. {rule['adverse_effect'].capitalize()} is a known effect of '{t_name}'{where}. {rule['message']}".strip(),
                        rule["recommendation"] or f"Consider whether '{t_name}' is the cause before prescribing a medicine for the symptom.",
                        rule["source"] or "SmartRx Prescribing Cascade Rules", t_name, **_p(rule), symptom_reported=True))
    return alerts


def baseline_conditions(kb: KnowledgeBase, ctx, lines):
    """Flag drugs contraindicated or needing caution for congenital / baseline conditions (e.g. G6PD, Long QT)."""
    alerts = []
    conds = [c.lower() for c in (getattr(ctx, "baseline_conditions", None) or [])]
    if not conds:
        return alerts
    for idx, it, _, ing in lines:
        if not ing:
            continue
        for code in conds:
            for rule in kb.baseline_rules.get(code, ()):
                if rule["moieties"] & ing:
                    alerts.append(_alert(
                        f"baseline-{rule['id']}-{idx}",
                        "baseline_condition",
                        rule["severity"],
                        f"Baseline Condition Alert ({rule['condition_name']}): {it['name']}",
                        rule["message"],
                        rule["recommendation"] or "Choose an alternative safe for this baseline condition.",
                        rule["source"] or "SmartRx Baseline Condition Rules",
                        it["name"],
                        **_p(rule),
                        condition_code=code,
                    ))
    return alerts


# ---- Phase 5: sick-day rules, "do not omit" maintenance drugs, and excipient checks --------------------

def sick_day_and_maintenance(kb: KnowledgeBase, ctx, lines, current):
    """Flag sick-day dose/hold rules during acute illness and warn if critical maintenance drugs are omitted."""
    alerts = []
    if getattr(ctx, "sick_day", False):
        flags = set(getattr(ctx, "illness_flags", None) or ())
        for idx, it, _, ing in lines:
            if not ing:
                continue
            for rule in kb.sick_day_rules:
                if not (rule["moieties"] & ing):
                    continue
                req = {c.strip().lower() for c in (rule.get("triggers") or ()) if c.strip()}
                if req and flags and not (req & flags):
                    continue
                alerts.append(_alert(
                    f"sick-day-{rule['id']}-{idx}",
                    "sick_day",
                    rule.get("severity") or "warning",
                    f"Sick-Day Guidance ({rule.get('action', 'review').replace('_', ' ').title()}): {it['name']}",
                    rule["message"],
                    rule.get("recommendation") or "Confirm sick-day plan with the patient and document when to resume.",
                    rule.get("source") or "SmartRx Sick-Day Rules",
                    it["name"],
                    action=rule.get("action"),
                    **_p(rule),
                ))

    prescribed_moieties = {m for _, _, _, ing in lines for m in ing}
    for rule in kb.maintenance_do_not_omit:
        for med_name, cing, med_source in current:
            if (rule["moieties"] & cing) and not (rule["moieties"] & prescribed_moieties):
                alerts.append(_alert(
                    f"do-not-omit-{rule['id']}-{med_name[:24]}",
                    "do_not_omit",
                    rule.get("severity") or "warning",
                    f"Do-Not-Omit Maintenance Medicine: {med_name}",
                    f"Patient is on '{med_name}' ({med_source}), which is a critical maintenance medicine not listed on this prescription. {rule['message']}".strip(),
                    rule.get("recommendation") or "Confirm whether this maintenance medicine is being continued separately or intentionally stopped.",
                    rule.get("source") or "SmartRx Maintenance Continuity Rules",
                    med_name,
                    **_p(rule),
                ))
    return alerts


def excipient_alerts(kb: KnowledgeBase, ctx, lines, notes):
    """Check prescribed items against excipient-sensitive baseline conditions (e.g. aspartame in PKU)."""
    alerts = []
    conds = {c.lower() for c in (getattr(ctx, "baseline_conditions", None) or [])}
    if not conds or not kb.excipient_rules:
        return alerts
    relevant = [r for r in kb.excipient_rules if r["condition_code"].lower() in conds]
    if not relevant:
        return alerts
    for idx, it, _, _ in lines:
        item_ex = {e.lower() for e in (it.get("excipients") or ())}
        if not item_ex:
            ex_names = ", ".join(sorted({r["excipient"] for r in relevant}))
            notes.add(f"{it['name']}: excipient content ({ex_names}) is not on record in the catalogue, so excipient safety was not checked")
            continue
        for rule in relevant:
            if rule["excipient"].lower() in item_ex:
                alerts.append(_alert(
                    f"excipient-{rule['id']}-{idx}",
                    "excipient",
                    rule.get("severity") or "critical",
                    f"Excipient Alert ({rule['excipient']} in {rule['condition_name']}): {it['name']}",
                    rule["message"],
                    rule.get("recommendation") or f"Choose a formulation free of {rule['excipient']}.",
                    rule.get("source") or "SmartRx Excipient Safety Rules",
                    it["name"],
                    excipient=rule["excipient"],
                    condition_code=rule["condition_code"],
                    **_p(rule),
                ))
    return alerts
