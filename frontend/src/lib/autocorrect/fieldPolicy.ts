/**
 * Which fields may be auto-corrected. Prose boxes (notes, complaints, history, remarks) yes; anything that holds an identifier, a name, a
 * drug, a code, a credential or a search term no: a "correction" there changes meaning. A field can force the choice with
 * data-autocorrect="on" | "off" (on the field or any parent).
 */
const SKIP_HINT =
  /(^|[^a-z])(name|first|last|middle|surname|father|mother|spouse|guardian|uhid|mrn|id|code|no|number|num|phone|mobile|tel|email|mail|pass(word)?|otp|pin|user(name)?|login|search|find|filter|drug|medicine|medication|brand|generic|molecule|salt|dose|dosage|strength|batch|lot|barcode|sku|url|link|ifsc|account|policy|claim|aadhaar|aadhar|pan|gst|icd|loinc|snomed|cpt|hsn)([^a-z]|$)/i

/** "Test Name", "Procedure Name", "Specialty Name", "Template Name": the word "name" there is a clinical term, not a person, so it is ordinary text. */
const CLINICAL_ENTITY = /(^|[^a-z])(tests?|exam(ination)?s?|investigations?|procedures?|diagnos[ie]s|specialt(y|ies)|templates?|departments?|wards?|treatments?|surgery|surgeries|services?|packages?|symptoms?|complaints?|conditions?|diseases?)([^a-z]|$)/i
const PERSON_OR_ID = /(^|[^a-z])(patient|doctor|dr|staff|user(name)?|contact|relative|guardian|attendant|first|last|full|given|family|middle|father|mother|spouse|supplier|vendor|signer|emergency|role|equipment|facility|code|id|no|number|search|find|filter|barcode|prefix|username|login)([^a-z]|$)/i
function isClinicalTermName(hints: string): boolean {
  return CLINICAL_ENTITY.test(hints) && !PERSON_OR_ID.test(hints)
}

const TEXT_INPUT_TYPES = new Set(["", "text"])

function attr(el: Element, name: string): string {
  return el.getAttribute(name) || ""
}

/** The visible label of a field: <label for>, a wrapping <label>, or the <label> just before it in the same box ("Product Name *"). */
function labelText(field: HTMLInputElement | HTMLTextAreaElement): string {
  const labelled = field.labels?.[0]?.textContent
  if (labelled) return labelled
  const sibling = field.previousElementSibling
  if (sibling && sibling.tagName === "LABEL") return sibling.textContent || ""
  const parentLabel = field.parentElement?.querySelector(":scope > label")
  return parentLabel && field.parentElement?.querySelectorAll("input,textarea,select").length === 1 ? parentLabel.textContent || "" : ""
}

function hintText(field: HTMLInputElement | HTMLTextAreaElement): string {
  return [attr(field, "name"), attr(field, "id"), attr(field, "placeholder"), attr(field, "aria-label"), attr(field, "inputmode"), labelText(field)]
    .join(" ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")        // camelCase -> words
    .replace(/[_.\-[\]]+/g, " ")
}

const MEDICINE_HINT = /(^|[^a-z])(drug|medicine|medication|brand|generic|molecule|salt|composition|(product|item)\s+name)s?([^a-z]|$)/i
const MEDICINE_EXCLUDE = /(^|[^a-z])(search|find|filter|code|id|no|number|batch|lot|barcode|sku|supplier|vendor|manufacturer|mfr|hsn|reason|notes?|remarks?|type|category|group|class|unit)([^a-z]|$)/i

/** A search box that looks up medicines only (not patients, bills, staff or a mixed global search). */
const MEDICINE_SEARCH_OTHER = /(^|[^a-z])(patient|patients|doctor|doctors|staff|user|bill|bills|invoice|invoices|receipt|prescription|prescriptions|record|debit|order|orders|report|template|templates|test|tests)([^a-z]|$)/i
function isMedicineSearch(hints: string): boolean {
  return /(search|find|filter)/i.test(hints) && /(medicine|medicines|drug|drugs|medication|pharmacy|formulary|stock)/i.test(hints) && !MEDICINE_SEARCH_OTHER.test(hints)
}

/** "medicine": a field that holds a drug name (corrected only to a known drug, and only when exactly one is close). "prose": ordinary text. null: untouched. */
export function fieldKind(el: Element | null): "prose" | "medicine" | null {
  if (!el || (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA")) return null
  const field = el as HTMLInputElement | HTMLTextAreaElement
  if (field.disabled || field.readOnly) return null
  const override = field.closest("[data-autocorrect]")?.getAttribute("data-autocorrect")
  if (override === "off") return null
  if (override === "medicine") return "medicine"
  if (el.tagName === "INPUT" && TEXT_INPUT_TYPES.has((attr(field, "type") || "").toLowerCase())) {
    const hints = hintText(field)
    if (isMedicineSearch(hints) && attr(field, "role") !== "combobox") return "medicine"
    if (MEDICINE_HINT.test(hints) && !MEDICINE_EXCLUDE.test(hints) && attr(field, "role") !== "combobox" && !attr(field, "list") && !attr(field, "aria-autocomplete")) return "medicine"
  }
  return isEligibleField(el) ? "prose" : null
}

export function isEligibleField(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false
  const tag = el.tagName
  if (tag !== "INPUT" && tag !== "TEXTAREA") return false
  const field = el as HTMLInputElement | HTMLTextAreaElement
  if (field.disabled || field.readOnly) return false

  const override = field.closest("[data-autocorrect]")?.getAttribute("data-autocorrect")
  if (override === "off") return false
  if (override === "on") return true

  // spellcheck="false" on a single-line box means an identifier; on a multi-line notes box it is only a styling choice (the doctor's Rx sheet).
  if ((tag === "INPUT" && attr(field, "spellcheck") === "false") || (attr(field, "autocomplete") === "off" && tag === "INPUT" && /search|find/i.test(attr(field, "placeholder")))) return false
  if (attr(field, "role") === "combobox" || attr(field, "aria-autocomplete") || attr(field, "list")) return false
  if (tag === "INPUT" && !TEXT_INPUT_TYPES.has((attr(field, "type") || "").toLowerCase())) return false
  const autocomplete = attr(field, "autocomplete").toLowerCase()
  if (autocomplete && autocomplete !== "off" && autocomplete !== "on") return false   // name, tel, email, one-time-code ...

  const hints = hintText(field)
  if (tag === "INPUT" && SKIP_HINT.test(hints) && !isClinicalTermName(hints)) return false
  if (tag === "TEXTAREA" && /(^|[^a-z])(drug|medicine|brand|generic|password|code)([^a-z]|$)/i.test(hints) && /name|search/i.test(hints)) return false
  return true
}
