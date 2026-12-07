/**
 * Which fields may be auto-corrected. Prose boxes (notes, complaints, history, remarks) yes; anything that holds an identifier, a name, a
 * drug, a code, a credential or a search term no: a "correction" there changes meaning. A field can force the choice with
 * data-autocorrect="on" | "off" (on the field or any parent).
 */
const SKIP_HINT =
  /(^|[^a-z])(name|first|last|middle|surname|father|mother|spouse|guardian|uhid|mrn|id|code|no|number|num|phone|mobile|tel|email|mail|pass(word)?|otp|pin|user(name)?|login|search|find|filter|drug|medicine|medication|brand|generic|molecule|salt|dose|dosage|strength|batch|lot|barcode|sku|url|link|ifsc|account|policy|claim|aadhaar|aadhar|pan|gst|icd|loinc|snomed|cpt|hsn)([^a-z]|$)/i

const TEXT_INPUT_TYPES = new Set(["", "text"])

function attr(el: Element, name: string): string {
  return el.getAttribute(name) || ""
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

  if (attr(field, "spellcheck") === "false" || attr(field, "autocomplete") === "off" && tag === "INPUT" && /search|find/i.test(attr(field, "placeholder"))) return false
  if (attr(field, "role") === "combobox" || attr(field, "aria-autocomplete") || attr(field, "list")) return false
  if (tag === "INPUT" && !TEXT_INPUT_TYPES.has((attr(field, "type") || "").toLowerCase())) return false
  const autocomplete = attr(field, "autocomplete").toLowerCase()
  if (autocomplete && autocomplete !== "off" && autocomplete !== "on") return false   // name, tel, email, one-time-code ...

  const hints = [attr(field, "name"), attr(field, "id"), attr(field, "placeholder"), attr(field, "aria-label"), attr(field, "inputmode")]
    .join(" ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")        // camelCase -> words
    .replace(/[_.\-[\]]+/g, " ")
  if (tag === "INPUT" && SKIP_HINT.test(hints)) return false
  if (tag === "TEXTAREA" && /(^|[^a-z])(drug|medicine|brand|generic|password|code)([^a-z]|$)/i.test(hints) && /name|search/i.test(hints)) return false
  return true
}
