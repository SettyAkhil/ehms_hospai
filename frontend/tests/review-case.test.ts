import { parsePastedConsultation, summariseConsultation } from "../src/lib/medicalVoiceAI"

let failed = 0
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : " -> " + detail}`)
  if (!ok) failed++
}

const transcript = [
  "Doctor: Good morning. What brings you in today?",
  "Patient: I have weakness, dizziness and I feel very thirsty. I am 52 years old and I weigh 82 kg.",
  "Doctor: Any fever or chest pain?",
  "Patient: I haven't experienced any fever. I haven't experienced chest pain.",
  "Doctor: Any constipation or diarrhoea?",
  "Patient: I haven't experienced constipation or diarrhoea.",
  "Doctor: Any allergies to medicines?",
  "Patient: I developed rashes and itching after taking Amoxicillin about 10 years ago.",
  "Patient: I have had type 2 diabetes since 2018 and hypertension since 2021. I take Metformin, Amlodipine and Atorvastatin.",
  "Patient: I drink tea with sugar three times a day.",
  "Doctor: Your blood pressure is 148/92. It is above the recommended range. Your random blood sugar is 268 mg/dL.",
  "Doctor: My provisional assessment is Type 2 Diabetes with inadequate glycaemic control.",
].join("\n")

const s = summariseConsultation(parsePastedConsultation(transcript), {})
const lower = (a: string[]) => a.map((x) => x.toLowerCase())

check("fever is denied, not present", lower(s.deniedSymptoms).some((x) => x.includes("fever")) && !s.symptoms.some((x) => /fever/i.test(x.term)), JSON.stringify({ denied: s.deniedSymptoms, present: s.symptoms.map((x) => x.term) }))
check("chest pain is denied, not present", lower(s.deniedSymptoms).some((x) => x.includes("chest")) && !s.symptoms.some((x) => /chest/i.test(x.term)), JSON.stringify({ denied: s.deniedSymptoms, present: s.symptoms.map((x) => x.term) }))
check("constipation and diarrhoea are both denied", lower(s.deniedSymptoms).some((x) => x.includes("constipation")) && lower(s.deniedSymptoms).some((x) => /diarr|loose/.test(x)), JSON.stringify(s.deniedSymptoms))
check("a historic rash after amoxicillin is a reaction, not a current symptom", !s.symptoms.some((x) => /rash|itch/i.test(x.term)), JSON.stringify(s.symptoms.map((x) => x.term)))
check("the amoxicillin reaction is recorded as a possible drug allergy", s.allergiesMentioned.some((a) => /amoxicillin/i.test(a)), JSON.stringify(s.allergiesMentioned))
check("'above the recommended range' is not the assessment", !/recommended range/i.test(s.assessment), s.assessment)
check("the doctor's provisional assessment is captured", /type 2 diabetes/i.test(s.assessment), s.assessment)
check("tea with sugar is not the doctor's advice", !s.advice.some((a) => /tea/i.test(a)), JSON.stringify(s.advice))
check("diabetes and hypertension are past history", s.pastHistory.some((h) => /diabet/i.test(h)) && s.pastHistory.some((h) => /hypertens/i.test(h)), JSON.stringify(s.pastHistory))

if (failed) {
  console.log(`\n${failed} FAILED`)
  process.exit(1)
}
console.log("\nall passed")
