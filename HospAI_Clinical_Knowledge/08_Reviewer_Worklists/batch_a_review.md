# SmartRx Batch A — Highest-Risk Clinical Review Package

Prepared for two-person clinical sign-off (reviewer + approver).

## 1. The 21 Prepared Draft Rules (`clinical_rules.csv`)

| # | Drug | Category | Condition | Severity | Source ID | Page | Jurisdiction | Quote Ready? |
|---:|---|---|---|---|---|---:|---|---|
| 1 | Ibuprofen | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 2 | Diclofenac | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 3 | Naproxen | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 4 | Aceclofenac | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 5 | Piroxicam | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 6 | Indomethacin | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 7 | Ketorolac | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 8 | Mefenamic Acid | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 9 | Etoricoxib | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 10 | Celecoxib | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 11 | Nimesulide | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 12 | Meloxicam | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 13 | Ketoprofen | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 14 | Flurbiprofen | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 15 | Lornoxicam | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 16 | Etodolac | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 17 | Nabumetone | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 18 | Dexketoprofen | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 19 | Tenoxicam | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 20 | Parecoxib | RENAL_CONTRAINDICATION | `eGFR < 60` | warning | SRC_223 | 8 | India | Yes |
| 21 | Doxycycline | PREGNANCY_CONTRAINDICATION | `Pregnancy Status == Pregnant` | critical | SRC_025 | 44 | India | Yes |

- **21-rule summary**: 21 with `source_id` + `page` + `quote` ready for verification; 0 needing citation completion.

## 2. Active Legacy Rules Needing Page/Quote Verification (`clinical_rules.csv`)

| Drug | Category | Condition | Severity | Current Source Text |
|---|---|---|---|---|
| Metformin | RENAL_CONTRAINDICATION | `eGFR < 30` | critical | KDIGO 2024 CKD Diabetes Guideline, Section 1.3 |
| Metformin | RENAL_DOSE_REDUCTION | `eGFR < 45` | warning | KDIGO 2024 CKD Diabetes Guideline, Section 1.3 |
| Enoxaparin | RENAL_DOSE_REDUCTION | `eGFR < 30` | warning | KDIGO 2024 CKD Guideline, Section 3.2 |
| Nitrofurantoin | RENAL_CONTRAINDICATION | `eGFR < 30` | warning | KDIGO 2024 / ICMR AMR Guidelines 2022 |
| Dabigatran | RENAL_CONTRAINDICATION | `eGFR < 30` | critical | KDIGO 2024 / EHRA NOAC Guidelines |
| Spironolactone | LAB_CONTRAINDICATION | `Serum Potassium > 5.0` | critical | MoHFW STG Cardiovascular Diseases (Section 4.3) |
| Telmisartan | PREGNANCY_CONTRAINDICATION | `Pregnancy Status == Pregnant` | critical | MoHFW STG Hypertension in Pregnancy |
| Sodium Valproate | PREGNANCY_CONTRAINDICATION | `Pregnancy Status == Pregnant` | critical | MoHFW STG Neurology / Epilepsy Guidelines |
| Methotrexate | PREGNANCY_CONTRAINDICATION | `Pregnancy Status == Pregnant` | critical | MoHFW STG Rheumatology / NLEM 2022 |
| Regular Insulin | HIGH_ALERT_MEDICATION | `Route IN IV, SC` | warning | ISMP High-Alert Medications in Acute Care 2024 |
| Potassium Chloride | HIGH_ALERT_MEDICATION | `Dosage Form == Concentrated Injection` | critical | ISMP High-Alert Medications in Acute Care 2024 |
| Heparin | HIGH_ALERT_MEDICATION | `Route == IV` | warning | ISMP High-Alert Medications in Acute Care 2024 |
| Colistin | ANTIMICROBIAL_STEWARDSHIP | `Classification == Reserve Antibiotic` | warning | ICMR Guidelines for Antimicrobial Use in Infectious Diseases 2022 |
| Meropenem | ANTIMICROBIAL_STEWARDSHIP | `Duration > 7` | warning | ICMR / NCDC National Treatment Guidelines for Antimicrobial Use |
| Morphine | HIGH_ALERT_MEDICATION | `Classification == ISMP High-Alert` | warning | ISMP High-Alert Medications in Acute Care Settings |
| Fentanyl | HIGH_ALERT_MEDICATION | `Classification == ISMP High-Alert` | warning | ISMP High-Alert Medications in Acute Care Settings |

## 3. High-Risk Reproductive Rules (Critical: 13 rows in `reproductive_risk.csv`)

| Target | Context | Severity | Current Status |
|---|---|---|---|
| ACE_INHIBITOR (class) | pregnancy | critical | draft |
| ARB (class) | pregnancy | critical | draft |
| VKA (class) | pregnancy | critical | draft |
| misoprostol (substance) | pregnancy | critical | draft |
| isotretinoin (substance) | pregnancy | critical | draft |
| leflunomide (substance) | pregnancy | critical | draft |
| mycophenolate (substance) | pregnancy | critical | draft |
| thalidomide (substance) | pregnancy | critical | draft |
| ribavirin (substance) | pregnancy | critical | draft |
| methotrexate (substance) | lactation | critical | draft |
| codeine (substance) | lactation | critical | draft |
| cyclophosphamide (substance) | lactation | critical | draft |
| leflunomide (substance) | lactation | critical | draft |

## 4. Reserve Antibiotics (7 rows in `antibiotic_policy.csv`)

| Drug | Tier | Restricted To | Status |
|---|---|---|---|
| colistin | reserve | Infectious diseases / microbiology approval | draft |
| polymyxin b | reserve | Infectious diseases / microbiology approval | draft |
| linezolid | reserve | Infectious diseases / microbiology approval | draft |
| tigecycline | reserve | Infectious diseases / microbiology approval | draft |
| daptomycin | reserve | Infectious diseases / microbiology approval | draft |
| fosfomycin | reserve | Infectious diseases / microbiology approval | draft |
| teicoplanin | reserve | Infectious diseases / microbiology approval | draft |

## 5. High-Risk Anticoagulant / Opioid / Critical Interactions (26 rows in `drug_interactions.csv`)

| Pair | Severity | Mechanism | Status |
|---|---|---|---|
| warfarin + NSAID | warning | Additive bleeding risk; GI mucosal injury | draft |
| warfarin + aspirin | warning | Additive bleeding risk | draft |
| warfarin + ciprofloxacin | warning | Reduced warfarin clearance | draft |
| warfarin + levofloxacin | warning | Raised INR | draft |
| warfarin + metronidazole | warning | CYP2C9 inhibition | draft |
| warfarin + fluconazole | warning | CYP2C9 inhibition | draft |
| warfarin + sulfamethoxazole | warning | CYP2C9 inhibition and protein-binding displacement | draft |
| warfarin + clarithromycin | warning | Raised INR | draft |
| warfarin + amiodarone | warning | CYP2C9 inhibition | draft |
| warfarin + rifampicin | warning | CYP induction | draft |
| DOAC + NSAID | warning | Additive bleeding risk | draft |
| DOAC + ANTIPLATELET | warning | Additive bleeding risk | draft |
| rivaroxaban + STRONG_CYP3A4_INHIBITOR | warning | CYP3A4/P-gp inhibition raises exposure | draft |
| apixaban + STRONG_CYP3A4_INHIBITOR | warning | CYP3A4/P-gp inhibition raises exposure | draft |
| NITRATE + PDE5_INHIBITOR | critical | Additive vasodilation (cGMP) | draft |
| MAOI + SSRI | critical | Serotonin syndrome | draft |
| MAOI + tramadol | critical | Serotonin syndrome / seizures | draft |
| MAOI + pethidine | critical | Serotonin syndrome / hypertensive crisis | draft |
| SSRI + tramadol | warning | Serotonin syndrome; lowered seizure threshold | draft |
| BENZODIAZEPINE + OPIOID | warning | Additive CNS and respiratory depression | draft |
| simvastatin + STRONG_CYP3A4_INHIBITOR | critical | CYP3A4 inhibition raises statin exposure | draft |
| lovastatin + STRONG_CYP3A4_INHIBITOR | critical | CYP3A4 inhibition raises statin exposure | draft |
| simvastatin + gemfibrozil | critical | Additive myopathy risk | draft |
| methotrexate + sulfamethoxazole | critical | Additive antifolate effect; reduced clearance | draft |
| methotrexate + trimethoprim | critical | Additive antifolate effect | draft |
| tizanidine + ciprofloxacin | critical | CYP1A2 inhibition | draft |
