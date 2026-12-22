"""Deterministic prescription safety evaluation. No LLM is involved in any alert.

Every alert is non-blocking: the prescriber stays in control. When the engine cannot check
something (unrecognised drug, no renal function, allergy text it cannot interpret) it says so
explicitly instead of staying silent.
"""
import re
from . import allergy as allergy_mod
from . import checks
from . import knowledge_service
from . import missing_info as missing_info_mod
from . import resolver as resolver_mod
from . import treatment as treatment_mod
from . import vocabulary
from .clinical import parse_duration_days, parse_number
from .config import ENGINE_VERSION
from .context import PatientContext
from .knowledge import KnowledgeBase

_SEV_RANK = {"critical": 0, "warning": 1, "info": 2}
_PROV_RANK = {"verified": 0, "hospital_policy": 0, "cited": 1}
_PARENTERAL = {"iv", "im", "sc", "intravenous", "intramuscular", "subcutaneous", "parenteral", "injection", "infusion"}
_ROUTE_ALIAS = {"intravenous": "iv", "intramuscular": "im", "subcutaneous": "sc", "subcut": "sc", "inj": "injection"}
_LAB_PARAM = {"serum potassium": "potassium", "potassium": "potassium", "alt": "alt", "ast": "ast", "qtc": "qtc_ms", "qtc interval": "qtc_ms"}

# Vital signs a rule may test (the `parameter` of a clinical rule). Values come from the request; a rule whose vital was not sent is
# reported as not evaluated, never assumed normal.
_VITAL_PARAM = {"systolic bp": "systolic_bp", "systolic blood pressure": "systolic_bp", "diastolic bp": "diastolic_bp",
                "diastolic blood pressure": "diastolic_bp", "pulse": "pulse", "heart rate": "pulse", "spo2": "spo2",
                "oxygen saturation": "spo2", "temperature": "temp_c", "respiratory rate": "resp_rate"}

# The check areas a prescriber would assume were looked at. Each is "covered" for a drug only when an active rule exists for it.
COVERAGE_AREAS = ("renal", "pregnancy", "interactions", "dose_limit", "liver")


def rule_coverage(kb: KnowledgeBase, ingredients) -> dict:
    """Which check areas have at least one active rule for these active ingredients.

    "No alert" means two different things: the drug was checked and is fine, or there is no rule for it at all.
    The prescriber must be able to tell them apart, so this reports the areas that had nothing to check against.
    """
    ing = set(ingredients or ())
    covered = set()
    if ing:
        for rule in kb.rules:
            if rule["moieties"] & ing:
                if rule["category"].startswith("RENAL"):
                    covered.add("renal")
                elif rule["category"].startswith("PREGNANCY"):
                    covered.add("pregnancy")
        if any(m in kb.ix_by_moiety for m in ing):
            covered.add("interactions")
        if any(m in kb.dose_limits for m in ing):
            covered.add("dose_limit")
        if any(m in kb.hepatic_rules for m in ing):
            covered.add("liver")
        if any(r["moieties"] & ing for r in kb.repro):
            covered.add("pregnancy")
    return {"checked": [a for a in COVERAGE_AREAS if a in covered], "no_rule_for": [a for a in COVERAGE_AREAS if a not in covered]}


def _source_ref(d):
    """'SRC_012, p.34' when a guideline page is cited, else None."""
    if d.get("source_id"):
        return d["source_id"] + (f", p.{d['source_page']}" if d.get("source_page") else "")
    return None


def _alert(aid, check, severity, title, message, recommendation, source, drug_name, rule=None, **extra):
    a = {"id": aid, "check": check, "drug_name": drug_name, "severity": severity, "is_blocking": False,
         "title": title, "message": message, "recommendation": recommendation, "source": source}
    if rule is not None:
        a["rule_id"] = rule["id"]
        a["knowledge_status"] = rule["status"]
        a["provenance"] = rule.get("provenance")
        a["source_ref"] = _source_ref(rule)
        a["source_jurisdiction"] = rule.get("jurisdiction")
    a.update(extra)
    return a


def _compare(op, actual, threshold):
    op = (op or "").strip().upper()
    if op == "IN":
        opts = {t.strip().lower() for t in str(threshold).split(",")}
        return str(actual).strip().lower() in opts
    if isinstance(actual, (int, float)):
        t = parse_number(threshold)
        if t is None:
            return None
        return {"<": actual < t, "<=": actual <= t, ">": actual > t, ">=": actual >= t,
                "==": actual == t, "!=": actual != t}.get(op)
    a, t = str(actual).strip().lower(), str(threshold).strip().lower()
    return {"==": a == t, "!=": a != t}.get(op)


def _norm_route(value):
    toks = {_ROUTE_ALIAS.get(t, t) for t in re.findall(r"[a-z]+", str(value or "").lower())}
    return toks


def _route_state(item, res, wanted):
    """True/False/None(unknown) for 'is this item given by one of the wanted routes'."""
    given = _norm_route(item.get("route"))
    if given:
        return bool(given & wanted) or (bool(given & _PARENTERAL) and bool(wanted & _PARENTERAL) and "injection" in given)
    hint = res.route_hint
    if hint == "parenteral":
        return None if wanted & _PARENTERAL else False
    if hint in ("oral", "topical", "ophthalmic", "inhalation"):
        return False
    return None


def _rule_applies(rule, item, res, ctx: PatientContext, idx, state):
    """Return an alert, or None. Mutates state for coverage reporting."""
    param = (rule["parameter"] or "").strip().lower()
    cat = rule["category"]
    drug = item["name"]
    lab_note = ""

    if param == "egfr":
        if ctx.egfr is None:
            state["renal_unknown"].setdefault(idx, rule["drug_name"])
            return None
        hit = _compare(rule["operator"], ctx.egfr, rule["threshold"])
        if not hit:
            return None
        if ctx.egfr_stale:
            lab_note = f" (note: the renal result is older than the freshness window, measured {ctx.egfr_measured_at})"
        return _alert(f"rule-{rule['id']}-{idx}", "renal", rule["severity"],
                      f"Renal Safety Alert (eGFR {ctx.egfr} mL/min/1.73m²)", rule["message"] + lab_note,
                      rule["recommendation"], rule["source"], drug, rule=rule,
                      egfr=ctx.egfr, egfr_source=ctx.egfr_source)

    if param == "pregnancy status":
        if ctx.pregnant and str(rule["threshold"]).strip().lower() == "pregnant" and rule["operator"].strip() == "==":
            return _alert(f"rule-{rule['id']}-{idx}", "pregnancy", rule["severity"], "Pregnancy Safety Alert",
                          rule["message"], rule["recommendation"], rule["source"], drug, rule=rule)
        return None

    if param in ("age", "age_years"):
        if ctx.age_years is None:
            state["not_evaluated"].add(f"{rule['drug_name']}: patient age not on record")
            return None
        if _compare(rule["operator"], ctx.age_years, rule["threshold"]):
            return _alert(f"rule-{rule['id']}-{idx}", "age", rule["severity"],
                          f"Age-Based Safety Alert ({ctx.age_years:g} yrs)",
                          rule["message"], rule["recommendation"], rule["source"], drug, rule=rule,
                          age_years=ctx.age_years)
        return None

    if param in _LAB_PARAM:
        value = ctx.labs.get(_LAB_PARAM[param])
        if value is None:
            state["not_evaluated"].add(f"{rule['drug_name']}: {rule['parameter']} not on record")
            return None
        if _compare(rule["operator"], value, rule["threshold"]):
            return _alert(f"rule-{rule['id']}-{idx}", "lab", rule["severity"], f"Lab-based Alert ({rule['parameter']} {value})",
                          rule["message"], rule["recommendation"], rule["source"], drug, rule=rule)
        return None

    if param in _VITAL_PARAM:
        value = ctx.vitals.get(_VITAL_PARAM[param])
        if value is None:
            state["not_evaluated"].add(f"{rule['drug_name']}: {rule['parameter']} not on record")
            return None
        if _compare(rule["operator"], value, rule["threshold"]):
            return _alert(f"rule-{rule['id']}-{idx}", "vital", rule["severity"], f"Vital-sign Alert ({rule['parameter']} {value:g})",
                          rule["message"], rule["recommendation"], rule["source"], drug, rule=rule)
        return None

    if param == "classification":
        return _alert(f"rule-{rule['id']}-{idx}", "stewardship" if cat == "ANTIMICROBIAL_STEWARDSHIP" else "high_alert",
                      rule["severity"], "ISMP High-Alert Medication" if cat == "HIGH_ALERT_MEDICATION" else "Reserve Antibiotic",
                      rule["message"], rule["recommendation"], rule["source"], drug, rule=rule)

    if param == "duration":
        days = parse_duration_days(item.get("duration"))
        if days is None:
            state["not_evaluated"].add(f"{rule['drug_name']}: duration not stated")
            return None
        if _compare(rule["operator"], days, rule["threshold"]):
            return _alert(f"rule-{rule['id']}-{idx}", "stewardship", rule["severity"], "Antimicrobial Stewardship Alert",
                          rule["message"], rule["recommendation"], rule["source"], drug, rule=rule, duration_days=days)
        return None

    if param in ("route", "dosage form"):
        generic_msg = " (route / dosage form was not specified, so this applies to all forms of the drug)"
        if param == "route":
            wanted = {_ROUTE_ALIAS.get(t.strip().lower(), t.strip().lower()) for t in str(rule["threshold"]).split(",")}
            state_ = _route_state(item, res, wanted)
        else:
            text = " ".join(str(x or "") for x in (item.get("dosage_form"), item.get("form"), item["name"], res.generic)).lower()
            wants_conc = "concentrat" in str(rule["threshold"]).lower()
            given = _norm_route(item.get("route"))
            if given and not (given & _PARENTERAL):
                state_ = False  # the prescriber stated a non-injection route
            elif wants_conc and "concentrat" in text and re.search(r"inject|infusion", text):
                state_ = True
            elif res.route_hint in ("oral", "topical", "ophthalmic", "inhalation"):
                state_ = False
            elif res.route_hint == "parenteral" or re.search(r"inject|infusion|\biv\b", text):
                state_ = None
            else:
                state_ = None
        if state_ is False:
            return None
        sev = rule["severity"] if state_ else "warning"
        return _alert(f"rule-{rule['id']}-{idx}", "high_alert", sev, "ISMP High-Alert Medication",
                      rule["message"] + ("" if state_ else generic_msg), rule["recommendation"], rule["source"], drug, rule=rule)

    state["not_evaluated"].add(f"{rule['drug_name']}: parameter '{rule['parameter']}' is not evaluable yet")
    return None


FUZZY_BUDGET = 8   # typo-correction attempts per evaluation: unrecognised names must not make a request slow


def evaluate(cur, kb: KnowledgeBase, ctx: PatientContext, items: list, hospital_id=None, mode: str = "live") -> dict:
    alerts, resolved, partial = [], [], []
    state = {"renal_unknown": {}, "not_evaluated": set()}

    # 1. resolve every prescribed line (DB catalogue + V3 Indian brand / generic / synonym fallback)
    for idx, it in enumerate(items):
        name = (it.get("medicine") or it.get("name") or "").strip()
        res = resolver_mod.resolve(cur, kb, name, it.get("strength"), allow_fuzzy=idx < FUZZY_BUDGET)
        if not res.matched or not res.moieties:
            v3_ident = knowledge_service.resolve_medicine_identity(
                cur, kb, name, strength_hint=it.get("strength"), allow_fuzzy=False, check_db_catalog=False
            )
            if v3_ident.identity_status == "IDENTIFIED":
                res.matched = True
                res.method = v3_ident.resolution_method
                res.confidence = v3_ident.confidence
                res.brand = res.brand or v3_ident.brand_name
                res.generic = res.generic or v3_ident.generic_name
                if v3_ident.moieties:
                    res.moieties = v3_ident.moieties
                if v3_ident.route and not res.route_hint:
                    res.route_hint = v3_ident.route.lower()
        resolved.append((idx, {**it, "name": name}, res))

    names_by_id = lambda moieties: ", ".join(kb.moiety_label(m) for m in moieties)  # noqa: E731

    for idx, item, res in resolved:
        name = item["name"]
        if not res.matched:
            partial.append(f"unrecognised_drug:{name}")
            alerts.append(_alert(f"unmapped-{idx}", "coverage", "info", "Manual / Unverified Formulary Drug",
                                 f"'{name}' was not matched to the drug catalogue. Deterministic safety checks are limited for this item.",
                                 "Verify the formulation, active ingredient and strength manually.",
                                 "SmartRx catalogue resolution", name))
        elif not res.moieties:
            partial.append(f"no_ingredient_mapping:{name}")
            alerts.append(_alert(f"unmapped-{idx}", "coverage", "info", "Active Ingredient Not Mapped",
                                 f"'{name}' ({res.brand}) is in the catalogue but has no active-ingredient mapping, so allergy, duplicate and dosing checks could not run.",
                                 "Verify the active ingredient manually.", "SmartRx catalogue resolution", name))
        elif res.ambiguous:
            partial.append(f"ambiguous_drug:{name}")
            alerts.append(_alert(f"ambiguous-{idx}", "coverage", "info", "Ambiguous Medicine Name",
                                 f"'{name}' matches products with different active ingredients; '{res.brand}' ({res.generic}) was assumed.",
                                 "Select the exact product from the catalogue search.", "SmartRx catalogue resolution", name,
                                 candidates=res.candidates))
        elif res.method == "fuzzy":
            partial.append(f"spelling_corrected:{name}")
            alerts.append(_alert(f"fuzzy-{idx}", "coverage", "info", "Medicine Name Interpreted",
                                 f"'{name}' was read as '{res.interpreted_as}'. Confirm this is the intended medicine.",
                                 "Select the exact product from the catalogue search.", "SmartRx catalogue resolution", name))

    def moieties_of(item, res):
        """Active moieties used for checks; unresolved lines fall back to substance words in their text."""
        if res.moieties:
            return set(res.moieties), "catalogue"
        words = re.findall(r"[a-z][a-z-]{3,}", item["name"].lower())
        found = {m for m in (kb.moiety_for_name(w) for w in words) if m}
        return found, "name_text"

    # 2. allergy + cross-reactivity
    for entry in ctx.allergies:
        if entry.kind == "unmapped":
            alerts.append(_alert(f"allergy-unmapped-{entry.text[:30]}", "allergy", "info", "Allergy Not Interpreted",
                                 f"The recorded allergy '{entry.text}' could not be matched to a drug or drug class and was NOT checked against this prescription.",
                                 "Review the allergy record and enter the allergen as a drug or class.", "SmartRx allergy matching",
                                 entry.text))
            partial.append(f"allergy_not_interpreted:{entry.text}")
            continue
        covered = allergy_mod.allergen_moieties(entry, kb)
        label = kb.classes[entry.code]["name"] if entry.kind == "class" and entry.code in kb.classes else kb.moiety_label(entry.code)
        status = kb.classes[entry.code]["status"] if entry.kind == "class" and entry.code in kb.classes else "approved"
        from_classes = {entry.code} if entry.kind == "class" else kb.moiety_classes.get(entry.code, set())
        for idx, item, res in resolved:
            ing, basis = moieties_of(item, res)
            hit = ing & covered
            if hit:
                sev_note = f" Recorded reaction: {entry.reaction}." if entry.reaction else ""
                alerts.append(_alert(f"allergy-{idx}-{entry.code}", "allergy", "critical",
                                     f"Critical Allergy Conflict: {label}",
                                     f"Patient has a documented allergy to {label} ('{entry.text}'). '{item['name']}' contains {names_by_id(sorted(hit))}.{sev_note}",
                                     "Choose an alternative from a different drug class, or document a clinical override.",
                                     "SmartRx Clinical Safety Engine / CDCI SubstanceMaster", item["name"],
                                     allergen=label, allergy_severity=entry.severity, matched_on=basis, knowledge_status=status))
                continue
            for x in kb.cross:
                if x["from_class"] in from_classes and x["to_class"] in kb.classes and ing & kb.classes[x["to_class"]]["members"]:
                    alerts.append(_alert(f"xreact-{idx}-{entry.code}-{x['to_class']}", "allergy", x["severity"],
                                         f"Possible Cross-Reactivity: {label} → {kb.classes[x['to_class']]['name']}",
                                         x["message"], x["recommendation"], x["source"], item["name"],
                                         allergen=label, matched_on=basis, knowledge_status=x["status"],
                                         provenance=x.get("provenance"), source_ref=_source_ref(x), source_jurisdiction=x.get("jurisdiction")))

    # 3. duplicate therapy (same active moiety on two lines)
    for i in range(len(resolved)):
        for j in range(i + 1, len(resolved)):
            a_ing, _ = moieties_of(resolved[i][1], resolved[i][2])
            b_ing, _ = moieties_of(resolved[j][1], resolved[j][2])
            shared = a_ing & b_ing
            if shared:
                n1, n2 = resolved[i][1]["name"], resolved[j][1]["name"]
                alerts.append(_alert(f"duplicate-{i}-{j}", "duplicate", "warning", "Duplicate Therapy Alert",
                                     f"'{n1}' and '{n2}' both contain {names_by_id(sorted(shared))}.",
                                     "Review the cumulative daily dose to avoid accidental overdose, or remove one line.",
                                     "SmartRx Rules Engine / CDCI active-ingredient mapping", f"{n1}, {n2}",
                                     shared_ingredients=[kb.moiety_label(m) for m in sorted(shared)]))

    # 4. typed clinical rules
    rule_covered = {"pregnancy": set(), "stewardship": set()}
    for idx, item, res in resolved:
        ing, _ = moieties_of(item, res)
        if not ing:
            continue
        seen, renal_best = set(), {}
        for rule in kb.rules:
            if rule["moieties"] & ing:
                a = _rule_applies(rule, item, res, ctx, idx, state)
                if not a or a["id"] in seen:
                    continue
                seen.add(a["id"])
                if a["check"] in rule_covered:
                    rule_covered[a["check"]].add(idx)
                if a["check"] == "renal":
                    # A contraindication supersedes a milder dose-reduction rule for the same drug.
                    group = rule["drug_name"].lower()
                    best = renal_best.get(group)
                    # strictest severity wins; at equal severity the better-sourced rule is the one shown
                    if best is None or (_SEV_RANK[a["severity"]], _PROV_RANK.get(a.get("provenance"), 2)) < (_SEV_RANK[best["severity"]], _PROV_RANK.get(best.get("provenance"), 2)):
                        renal_best[group] = a
                    continue
                alerts.append(a)
        alerts.extend(renal_best.values())

    # 5. Phase 2: interactions, dose limits, pregnancy/lactation, antibiotic policy, formulary
    lines = [(idx, item, res, moieties_of(item, res)[0]) for idx, item, res in resolved]
    current = []
    for med in ctx.current_meds:
        cres = resolver_mod.resolve(cur, kb, med["name"], allow_fuzzy=False)
        cing, _ = moieties_of({"name": med["name"]}, cres)
        if cing:
            current.append((med["name"], cing, med["source"]))
        else:
            state["not_evaluated"].add(f"{med['name']} (current medication): not recognised, interactions not checked")
    # already on the same active ingredient: a refill and a mistake look the same, so this asks, it does not accuse
    for i, it, _, ing in lines:
        for med_name, cing, med_source in current:
            shared = ing & cing
            if shared and med_name.strip().lower() != it["name"].strip().lower():
                alerts.append(_alert(f"duplicate-current-{i}-{med_name[:40]}", "duplicate", "info", "Already On This Ingredient",
                                     f"'{it['name']}' contains {names_by_id(sorted(shared))}, which the patient already has as '{med_name}' ({med_source}).",
                                     "Confirm this replaces or continues the earlier medicine and is not an extra dose of the same ingredient.",
                                     "SmartRx Rules Engine / active-ingredient mapping", it["name"],
                                     shared_ingredients=[kb.moiety_label(m) for m in sorted(shared)]))
    alerts.extend(checks.interactions(kb, [(i, it["name"], ing) for i, it, _, ing in lines if ing], current))
    alerts.extend(checks.same_class_duplicates(kb, lines, current))
    alerts.extend(checks.prescribing_cascades(kb, lines, current, ctx.reported_symptoms))
    alerts.extend(checks.drug_side_effect_review(kb, lines, current, ctx.reported_symptoms))
    alerts.extend(checks.baseline_conditions(kb, ctx, lines))
    alerts.extend(checks.sick_day_and_maintenance(kb, ctx, lines, current))
    alerts.extend(checks.excipient_alerts(kb, ctx, lines, state["not_evaluated"]))
    known_conditions = set(vocabulary.baseline_condition_codes())
    for code in ctx.baseline_conditions:
        if code not in known_conditions:
            state["not_evaluated"].add(f"baseline condition '{code}' is not a recognised code: no baseline rules were applied for it")
        elif code not in kb.baseline_rules:
            state["not_evaluated"].add(f"baseline condition '{code}': no reviewed rules on file, so no drug was checked against it")
    alerts.extend(checks.dose_limits(kb, ctx, [l for l in lines if l[3]], state["not_evaluated"]))
    alerts.extend(checks.reproductive(kb, ctx, [l for l in lines if l[3]], rule_covered["pregnancy"], state["not_evaluated"]))
    alerts.extend(checks.hepatic(kb, ctx, [l for l in lines if l[3]], state["not_evaluated"]))
    alerts.extend(checks.policy_and_formulary(cur, kb, hospital_id, [l for l in lines if l[3]], rule_covered["stewardship"]))

    # 6. National guideline suitability check against the visit diagnosis
    guideline_summary = {"concordant": 0, "off_guideline": 0, "avoid": 0}
    item_suitability = {}
    if getattr(ctx, "diagnosis", None):
        for idx, item, res, ing in lines:
            status_label, g_alert = treatment_mod.evaluate_guideline_suitability(kb, ctx.diagnosis, item["name"], ing)
            item_suitability[idx] = status_label
            if status_label in ("first_line", "alternative", "adjunct"):
                guideline_summary["concordant"] += 1
            elif status_label == "off_guideline":
                guideline_summary["off_guideline"] += 1
            elif status_label == "avoid":
                guideline_summary["avoid"] += 1
            if g_alert:
                alerts.append(_alert(
                    f"guideline-{idx}",
                    "guideline",
                    g_alert["severity"],
                    g_alert["title"],
                    g_alert["message"],
                    g_alert["recommendation"],
                    g_alert["source"],
                    item["name"],
                    source_ref=g_alert.get("source_ref"),
                    source_jurisdiction=g_alert.get("source_jurisdiction"),
                    provenance=g_alert.get("provenance"),
                    knowledge_status=g_alert.get("knowledge_status"),
                ))

    for idx, drug in state["renal_unknown"].items():
        name = resolved[idx][1]["name"]
        partial.append(f"renal_function_unknown:{name}")
        alerts.append(_alert(f"renal-unknown-{idx}", "renal", "info", f"Renal Function Not On Record ({drug})",
                             f"'{name}' needs renal dose checking, but no recent eGFR/creatinine (or the data needed to compute eGFR) is available, so it was not checked.",
                             "Enter a recent eGFR or serum creatinine (with age and sex) and re-check.",
                             "KDIGO 2024 CKD Guideline", name))

    for m in ctx.missing:
        if m.startswith("egfr_not_computed") or m == "allergy_status_not_recorded":
            partial.append(m)
    alerts.sort(key=lambda a: (_SEV_RANK.get(a["severity"], 3), a["id"]))

    coverage_by_idx = {idx: rule_coverage(kb, ing) for idx, _item, _res, ing in lines}
    AREA_LABEL = {"renal": "kidney function", "pregnancy": "pregnancy/breastfeeding", "interactions": "drug interactions",
                  "dose_limit": "maximum dose", "liver": "liver disease"}

    def _item_assessment(idx, item, res):
        cov = coverage_by_idx.get(idx) or rule_coverage(kb, ())
        drug_l = item["name"].strip().lower()
        drug_alerts = [
            a for a in alerts
            if a.get("check") != "coverage" and drug_l and drug_l in str(a.get("drug_name") or "").lower()
        ]
        crit = [a for a in drug_alerts if a.get("severity") == "critical"]
        warn = [a for a in drug_alerts if a.get("severity") == "warning"]
        suit = item_suitability.get(idx, "no_guideline")
        if crit:
            return {
                "verdict": "critical",
                "label": crit[0]["title"],
                "message": crit[0]["message"],
                "suggestion": crit[0].get("recommendation") or "Review and choose a safer alternative.",
            }
        if warn:
            return {
                "verdict": "caution",
                "label": warn[0]["title"],
                "message": warn[0]["message"],
                "suggestion": warn[0].get("recommendation") or "Confirm clinical suitability and monitor.",
            }
        if suit in ("first_line", "alternative", "adjunct"):
            role_label = suit.replace("_", "-")
            diag = getattr(ctx, "diagnosis", "") or "this diagnosis"
            return {
                "verdict": "recommended",
                "label": f"Okay · {role_label.title()} for {diag}",
                "message": f"'{item['name']}' is {role_label} per national guidelines for {diag}, with no allergy, duplicate, interaction, or dose alerts.",
                "suggestion": "Appropriate medicine — continue with standard dosing and patient counseling.",
            }
        if res.matched and not cov["checked"]:
            return {
                "verdict": "not_covered",
                "label": "No rule on file · verify manually",
                "message": f"'{item['name']}' was recognised, but SmartRx has no safety rule for it (kidney, pregnancy, interactions, maximum dose, liver). "
                           "'No alert' here means nothing was checked, not that it is safe.",
                "suggestion": "Check dose, interactions and the patient's kidney, liver and pregnancy status yourself, or use the guideline reference below.",
            }
        if res.matched:
            gaps = ", ".join(AREA_LABEL[a] for a in cov["no_rule_for"])
            done = ", ".join(AREA_LABEL[a] for a in cov["checked"])
            return {
                "verdict": "okay",
                "label": "No alerts · partly covered" if gaps else "Okay · No safety alerts",
                "message": f"'{item['name']}': no alert from the allergy, duplicate and rule checks. Rules exist for: {done}."
                           + (f" No rule on file for: {gaps}, so those were not checked." if gaps else ""),
                "suggestion": "Verify the indication against the diagnosis" + (f" and check {gaps} yourself." if gaps else "."),
            }
        return {
            "verdict": "unmapped",
            "label": "Manual / AI Review",
            "message": f"'{item['name']}' is not in the local drug catalogue; deterministic rule coverage is limited.",
            "suggestion": "See AI clinical pharmacology check below or verify active ingredient and dose.",
        }

    def _five_dim_statuses(idx, item, res, ing):
        cov = coverage_by_idx.get(idx) or rule_coverage(kb, ())
        drug_l = item["name"].strip().lower()
        drug_alerts = [
            a for a in alerts
            if a.get("check") != "coverage" and drug_l and drug_l in str(a.get("drug_name") or "").lower()
        ]
        suit = item_suitability.get(idx, "no_guideline")

        # 1. Medicine identity status
        if not res.matched:
            med_status = "NOT_MAPPED"
        elif res.ambiguous or res.method == "fuzzy" or not ing:
            med_status = "AMBIGUOUS"
        else:
            med_status = "IDENTIFIED"

        # 2. Patient fact status
        allergy_missing = "allergy_status_not_recorded" in partial
        renal_missing = idx in state["renal_unknown"]
        if allergy_missing and renal_missing:
            fact_status = "MISSING"
        elif any(a.get("check") == "allergy" and a.get("matched_on") for a in drug_alerts):
            fact_status = "VERIFIED"
        elif renal_missing or allergy_missing:
            fact_status = "MISSING"
        else:
            fact_status = "VERIFIED"

        # 3. Clinical knowledge status
        if suit in ("first_line", "alternative", "adjunct", "avoid", "off_guideline") or cov["checked"]:
            knowledge_status = "APPROVED_EVIDENCE_FOUND"
        elif res.matched:
            knowledge_status = "NO_MATCHING_EVIDENCE"
        else:
            knowledge_status = "NO_MATCHING_EVIDENCE"

        # 4. Rule execution status
        if any(a.get("severity") in ("critical", "warning") for a in drug_alerts):
            rule_status = "ALERT"
        elif renal_missing or any(item["name"].lower() in n.lower() for n in state["not_evaluated"]):
            rule_status = "PATIENT_DATA_REQUIRED"
        elif cov["checked"] or suit in ("first_line", "alternative", "adjunct"):
            rule_status = "PASS"
        else:
            rule_status = "APPROVED_RULE_UNAVAILABLE"

        # 5. Clinical assessment status
        if any(a.get("severity") == "critical" for a in drug_alerts):
            assess_status = "POTENTIALLY_INAPPROPRIATE"
        elif any(a.get("severity") == "warning" for a in drug_alerts) or suit == "off_guideline":
            assess_status = "CLINICAL_REVIEW_REQUIRED"
        elif med_status != "IDENTIFIED" or rule_status in ("PATIENT_DATA_REQUIRED", "APPROVED_RULE_UNAVAILABLE"):
            assess_status = "ASSESSMENT_INCOMPLETE" if med_status == "NOT_MAPPED" or rule_status == "PATIENT_DATA_REQUIRED" else "CLINICAL_REVIEW_REQUIRED"
        elif suit in ("first_line", "alternative", "adjunct") and fact_status == "VERIFIED":
            assess_status = "SUPPORTED"
        else:
            assess_status = "CONDITIONALLY_SUPPORTED"

        parts = [
            f"Medicine identity: {'Verified' if med_status == 'IDENTIFIED' else med_status.replace('_', ' ').title()}",
            f"Clinical knowledge: {knowledge_status.replace('_', ' ').title()}",
            f"Rule execution: {rule_status.replace('_', ' ').title()}",
        ]
        if fact_status == "MISSING":
            parts.append("Patient-specific assessment: Pending required patient information")
        return {
            "medicine_identity_status": med_status,
            "patient_fact_status": fact_status,
            "clinical_knowledge_status": knowledge_status,
            "rule_execution_status": rule_status,
            "clinical_assessment_status": assess_status,
            "status_explanation": ". ".join(parts) + ".",
        }

    missing_items, intelligent_questions = missing_info_mod.analyze_missing_information(
        ctx=ctx, resolved_items=lines, kb=kb, state=state, partial=partial
    )

    return {
        "engine_version": ENGINE_VERSION,
        "mode": mode,
        "rule_set_version": kb.version,
        "check_status": "partial" if partial else "complete",
        "partial_reasons": sorted(set(partial)),
        "evaluated_count": len(resolved),
        "has_critical": any(a["severity"] == "critical" for a in alerts),
        "has_warning": any(a["severity"] == "warning" for a in alerts),
        "alerts": alerts,
        "items": [{"index": i, "input": r.input, "matched": r.matched, "method": r.method, "confidence": r.confidence,
                   "ambiguous": r.ambiguous, "brand": r.brand, "generic": r.generic,
                   "ingredients": [kb.moiety_label(m) for m in r.moieties], "nlem_level": r.nlem_level,
                   "route_hint": r.route_hint, "strengths": r.strengths,
                   "guideline_role": item_suitability.get(i), "assessment": _item_assessment(i, item, r),
                   "statuses": _five_dim_statuses(i, item, r, ing),
                   "rule_coverage": coverage_by_idx.get(i)}
                  for (i, item, r), (_, _, _, ing) in zip(resolved, lines)],
        "context": ctx.summary(),
        "guideline_suitability": guideline_summary,
        "missing_info": missing_items,
        "intelligent_questions": intelligent_questions,
        "coverage": {"rules_not_evaluated": sorted(state["not_evaluated"]),
                     "drugs_without_rules": [it["name"] for i, it, r in resolved if r.matched and not (coverage_by_idx.get(i) or {}).get("checked")]},
    }
