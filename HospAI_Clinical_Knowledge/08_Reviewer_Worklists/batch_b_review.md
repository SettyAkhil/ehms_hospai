# SmartRx Batch B — Dose Limits & Reproductive Risk

- **Dose limits**: 37 draft rows (`dose_limits.csv`)
- **Pregnancy & lactation**: 22 draft rows (`reproductive_risk.csv`)

## Dose Limits (Drafts)

| Drug | Population | Max Single (mg) | Max Daily (mg) | Max mg/kg/day | Note |
|---|---|---:|---:|---:|---|
| paracetamol | adult | 1000 | 4000 | - | Lower the limit (e.g. 3 g/day) in liver disease, malnutrition, chronic alcohol use |
| paracetamol | child | - | - | 75 | Weight-based; do not exceed adult maximum |
| ibuprofen | adult | 800 | 2400 | - | Use the lowest effective dose for the shortest time |
| ibuprofen | child | - | - | 40 | Weight-based |
| diclofenac | adult | 75 | 150 | - |  |
| naproxen | adult | 500 | 1250 | - |  |
| aceclofenac | adult | 100 | 200 | - |  |
| etoricoxib | adult | 120 | 120 | - | Higher doses only for short acute use |
| tramadol | adult | 100 | 400 | - | Lower in the elderly and renal impairment |
| metformin | adult | 1000 | 3000 | - | Reduce in renal impairment (see renal rules) |
| domperidone | adult | 10 | 30 | - | QT risk; shortest duration |
| ondansetron | adult | 16 | 24 | - | QT risk at high doses |
| pantoprazole | adult | 80 | 80 | - |  |
| amoxicillin | adult | 1000 | 3000 | - |  |
| amoxicillin | child | - | - | 90 | High-dose regimen ceiling |
| ciprofloxacin | adult | 750 | 1500 | - |  |
| levofloxacin | adult | 750 | 750 | - |  |
| metronidazole | adult | 1000 | 4000 | - |  |
| ceftriaxone | child | - | - | 100 | Weight-based; maximum 4 g/day |
| ceftriaxone | adult | 4000 | 4000 | - |  |
| cefixime | child | - | - | 8 | Weight-based |
| atorvastatin | adult | 80 | 80 | - |  |
| simvastatin | adult | 40 | 40 | - | 80 mg is no longer recommended (myopathy risk) |
| rosuvastatin | adult | 40 | 40 | - | Start lower in Asian patients and renal impairment |
| amlodipine | adult | 10 | 10 | - |  |
| telmisartan | adult | 80 | 80 | - |  |
| enalapril | adult | 40 | 40 | - |  |
| cetirizine | adult | 10 | 10 | - |  |
| levocetirizine | adult | 5 | 5 | - |  |
| montelukast | adult | 10 | 10 | - |  |
| gabapentin | adult | 1200 | 3600 | - | Reduce in renal impairment |
| pregabalin | adult | 300 | 600 | - | Reduce in renal impairment |
| alprazolam | adult | 2 | 4 | - | Dependence risk; shortest duration |
| lorazepam | adult | 4 | 10 | - |  |
| sildenafil | adult | 100 | 100 | - | Once daily at most for erectile dysfunction |
| tadalafil | adult | 20 | 20 | - | As-needed use; once daily at most |
| methotrexate | adult | 25 | - | - | Non-oncology use is WEEKLY: daily dosing is a recognised fatal error |

## Reproductive Risk (Drafts)

| Target | Context | Severity | Message |
|---|---|---|---|
| ACE_INHIBITOR (class) | pregnancy | critical | ACE inhibitors cause fetal toxicity (renal failure, oligohydramnios, skull hypoplasia), particularly in the 2nd and 3rd trimesters. |
| ARB (class) | pregnancy | critical | ARBs cause fetal toxicity (renal failure, oligohydramnios, skull hypoplasia), particularly in the 2nd and 3rd trimesters. |
| VKA (class) | pregnancy | critical | Warfarin crosses the placenta: embryopathy in the 1st trimester and fetal bleeding later. |
| misoprostol (substance) | pregnancy | critical | Misoprostol is an abortifacient and teratogen. |
| isotretinoin (substance) | pregnancy | critical | Isotretinoin is a potent teratogen. |
| leflunomide (substance) | pregnancy | critical | Leflunomide is teratogenic. |
| mycophenolate (substance) | pregnancy | critical | Mycophenolate causes miscarriage and congenital malformations. |
| thalidomide (substance) | pregnancy | critical | Thalidomide causes severe birth defects. |
| ribavirin (substance) | pregnancy | critical | Ribavirin is teratogenic. |
| STATIN (class) | pregnancy | warning | Statins are generally avoided in pregnancy. |
| TETRACYCLINE (class) | pregnancy | warning | Tetracyclines can affect fetal teeth and bone development, mainly after the first trimester. |
| FLUOROQUINOLONE (class) | pregnancy | warning | Fluoroquinolones are generally avoided in pregnancy. |
| NSAID (class) | pregnancy | warning | NSAIDs are best avoided in pregnancy, especially from 20 weeks (oligohydramnios, ductus arteriosus constriction). |
| sulfamethoxazole (substance) | pregnancy | warning | Co-trimoxazole near term can cause neonatal kernicterus, and trimethoprim is a folate antagonist in the first trimester. |
| lithium (substance) | pregnancy | warning | Lithium is associated with cardiac malformations in the first trimester. |
| methotrexate (substance) | lactation | critical | Methotrexate is excreted in breast milk and can cause infant toxicity. |
| amiodarone (substance) | lactation | warning | Amiodarone and its iodine content pass into breast milk (infant thyroid effects). |
| codeine (substance) | lactation | critical | Codeine can cause life-threatening infant opioid toxicity in ultra-rapid metabolisers. |
| tramadol (substance) | lactation | warning | Tramadol passes into breast milk and may cause infant sedation or breathing difficulty. |
| lithium (substance) | lactation | warning | Lithium reaches high levels in breast milk. |
| cyclophosphamide (substance) | lactation | critical | Cyclophosphamide is excreted in breast milk and is cytotoxic. |
| leflunomide (substance) | lactation | critical | Leflunomide is not recommended during breastfeeding. |
