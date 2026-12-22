import type { CaseReview } from "../services/smartrx"

/**
 * One readable account of the review, built only from findings that were already validated (the rules engine's alerts, the supported
 * concerns, the assessments, the gaps). The model's free text is not used here. Key points are marked so they can be highlighted.
 */
export interface Seg { text: string; mark?: "danger" | "caution" | "good" | "key" }
export interface Paragraph { title: string; segs: Seg[] }

const t = (text: string, mark?: Seg["mark"]): Seg => ({ text, mark })
const list = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`)
const dedupe = (items: string[]) => [...new Set(items.map((i) => i.trim()).filter(Boolean))]

const WORDS: Record<string, string> = {
  appropriate_within_scope: "appropriate within the reviewed scope",
  conditionally_appropriate: "conditionally appropriate",
  requires_review: "needs review",
  high_risk: "high risk",
  insufficient_evidence: "not assessable on the evidence available",
}

export function buildNarrative(review: CaseReview): Paragraph[] {
  const out: Paragraph[] = []
  const alerts = review.deterministic?.alerts ?? []
  const critical = alerts.filter((a) => a.severity === "critical")
  const others = alerts.filter((a) => a.severity !== "critical")

  // 1. What must be dealt with first.
  if (!review.deterministic?.ran) {
    out.push({ title: "Safety check", segs: [t("The rules-based safety check did not run for this review. ", "caution"), t("This summary is not a clearance.")] })
  } else if (critical.length) {
    const segs: Seg[] = [t("Act on this first. ")]
    critical.forEach((a, i) => {
      segs.push(t(`${a.title}${a.drug_name ? ` (${a.drug_name})` : ""}`, "danger"))
      segs.push(t(`${a.message ? `: ${a.message}` : ""}${a.recommendation ? ` ${a.recommendation}` : ""}${i < critical.length - 1 ? " " : ""}`))
    })
    out.push({ title: "Critical safety findings", segs })
  } else if (review.deterministic.check_status === "complete") {
    out.push({ title: "Safety check", segs: [t("The rules engine raised no critical finding for the information entered. "), t("That is not a clearance of the prescription.", "key")] })
  } else {
    out.push({ title: "Safety check", segs: [t("The safety check was incomplete. ", "caution"), t("This is not a pass.")] })
  }
  if (others.length) {
    out.push({
      title: "Other findings from the safety engine",
      segs: [t(`${others.length} further finding${others.length > 1 ? "s" : ""}: `), t(list(dedupe(others.map((a) => `${a.title}${a.drug_name ? ` (${a.drug_name})` : ""}`))), "caution"), t(".")],
    })
  }

  // 2. The medicines, together, in one sentence per assessment.
  const byAssessment = new Map<string, string[]>()
  for (const m of review.medicine_reviews ?? []) byAssessment.set(m.assessment, [...(byAssessment.get(m.assessment) ?? []), m.medicine])
  if (byAssessment.size) {
    const segs: Seg[] = []
    for (const [a, names] of byAssessment) {
      const mark: Seg["mark"] = a === "high_risk" ? "danger" : a === "requires_review" || a === "insufficient_evidence" ? "caution" : a === "appropriate_within_scope" ? "good" : "key"
      segs.push(t(list(dedupe(names)), mark), t(` ${names.length > 1 ? "are" : "is"} ${WORDS[a] ?? a}. `))
    }
    const why = (review.medicine_reviews ?? []).map((m) => m.benefit_for_patient).filter(Boolean)
    if (why.length) segs.push(t(dedupe(why).slice(0, 3).join(" ")))
    out.push({ title: "The prescription as a whole", segs })
  }
  const good = review.positive_observations ?? []
  if (good.length) {
    out.push({ title: "What is well supported", segs: [t(dedupe(good.map((p) => `${p.medicine}: ${p.observation}`)).join(" "), "good"), t(" Each of these is backed by an approved guideline entry.")] })
  }

  // 3. Concerns that the dataset supports.
  const concerns = review.concerns ?? []
  if (concerns.length) {
    const segs: Seg[] = []
    concerns.forEach((c) => {
      segs.push(t(`${c.title}${c.medicine ? ` (${c.medicine})` : ""}`, c.severity === "important" ? "danger" : "caution"), t(`${c.detail ? `: ${c.detail}` : ""}. `))
    })
    out.push({ title: "Concerns the guideline data supports", segs })
  }

  // 4. Conditions already present.
  const conditions = review.condition_reviews ?? []
  if (conditions.length) {
    const segs: Seg[] = []
    conditions.forEach((c) => {
      segs.push(t(c.condition, "key"), t(`${c.current_situation ? `: ${c.current_situation}` : ""}${c.monitoring.length ? ` Monitor ${list(c.monitoring)}.` : ""} `))
    })
    out.push({ title: "Existing conditions", segs })
  }

  // 5. What to do next.
  const alt = review.alternatives ?? []
  if (alt.length) out.push({ title: "Alternatives to consider", segs: alt.flatMap((a) => [t(`${a.option}`, "key"), t(` instead of ${a.instead_of}: ${a.reason}. `)]) })
  const inv = review.investigations ?? []
  if (inv.length) out.push({ title: "Investigations and monitoring", segs: [t(list(dedupe(inv.map((i) => i.test))), "key"), t(` — ${dedupe(inv.map((i) => i.reason)).slice(0, 2).join("; ")}.`)] })
  const gaps = review.gaps ?? []
  if (gaps.length) out.push({ title: "Not known yet", segs: [t(list(dedupe(gaps)), "caution"), t(". These were treated as unknown, not as normal.")] })
  return out
}
