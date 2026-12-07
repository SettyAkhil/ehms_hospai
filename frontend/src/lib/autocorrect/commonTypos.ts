/**
 * Frequent typing mistakes with one certain answer. Checked first, so very short words ("teh") can be fixed without guessing from a
 * dictionary. Every entry maps a lowercase non-word to the word it was meant to be; a wrong entry here would corrupt text, so each is
 * a mistake that cannot be anything else.
 */
export const COMMON_TYPOS: Readonly<Record<string, string>> = {
  teh: "the", hte: "the", adn: "and", nad: "and", taht: "that", thsi: "this", tihs: "this", wiht: "with", waht: "what", yuo: "you",
  recieve: "receive", recieved: "received", wich: "which", becuase: "because", becasue: "because", definately: "definitely",
  seperate: "separate", occured: "occurred", untill: "until", adress: "address", beleive: "believe", freind: "friend", thier: "their",
  // how a prescription is written: frequency, timing, duration
  twise: "twice", twic: "twice", twicce: "twice", twicw: "twice", thrise: "thrice", thric: "thrice", onse: "once", onc: "once",
  dat: "day", dya: "day", dayly: "daily", daly: "daily", dialy: "daily", daliy: "daily", dailly: "daily", wekly: "weekly", weakly: "weekly",
  mornin: "morning", moring: "morning", evenig: "evening", evning: "evening", nite: "night", nigth: "night", nigt: "night",
  befor: "before", beofre: "before", afer: "after", aftr: "after", meals: "meals", mels: "meals", fod: "food", foood: "food",
  weeks: "weeks", wks: "weeks", moths: "months", mnths: "months", daus: "days", dys: "days",
  // clinical
  paitent: "patient", pateint: "patient", patinet: "patient", paitents: "patients", pateints: "patients",
  dignosis: "diagnosis", diagnois: "diagnosis", diagosis: "diagnosis", daignosis: "diagnosis",
  hypertention: "hypertension", hypotention: "hypotension", diabeties: "diabetes", diabetis: "diabetes",
  tempreture: "temperature", temprature: "temperature", temperture: "temperature",
  presciption: "prescription", perscription: "prescription", prescripton: "prescription",
  medcine: "medicine", medecine: "medicine", medicin: "medicine", medicines: "medicines",
  headace: "headache", hedache: "headache", headach: "headache", vomitting: "vomiting", vommiting: "vomiting",
  diarhea: "diarrhoea", diarrhea: "diarrhoea", diarhoea: "diarrhoea", dizzyness: "dizziness", dizzines: "dizziness",
  pregnent: "pregnant", pregnency: "pregnancy", pregancy: "pregnancy", alergy: "allergy", allergey: "allergy", alergic: "allergic",
  symtoms: "symptoms", symptons: "symptoms", sympton: "symptom", symtom: "symptom", complian: "complaint", complaing: "complaining",
  tratment: "treatment", treatement: "treatment", follwup: "follow-up", folowup: "follow-up", investigaton: "investigation",
  infecton: "infection", infeciton: "infection", antibiotics: "antibiotics", antibiotcs: "antibiotics", antibotic: "antibiotic",
  fevar: "fever", feaver: "fever", cogh: "cough", couph: "cough", breathlessnes: "breathlessness", brethlessness: "breathlessness",
  abdomen: "abdomen", abdomin: "abdomen", constipaton: "constipation", consitpation: "constipation", nausia: "nausea", nauseous: "nauseous",
  sugery: "surgery", surgey: "surgery", opertion: "operation", operaton: "operation", dosege: "dosage", dossage: "dosage",
  tablt: "tablet", tabelt: "tablet", tabletts: "tablets", capsul: "capsule", injecton: "injection", injecion: "injection",
}
