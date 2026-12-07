# SmartRx Batch E — Same-Class Duplicates, Prescribing Cascades & Baseline Conditions

## 1. Drug Classes (`drug_classes.csv`) — Decide Where Doubling Is Never Right

| Class Code | Name | Kind | Status | Recommended Duplicate Alert? |
|---|---|---|---|---|
| PENICILLIN | Penicillins | allergy | approved | Keep OFF (intentional dual therapy exists) |
| CEPHALOSPORIN | Cephalosporins | allergy | approved | Keep OFF (intentional dual therapy exists) |
| SULFONAMIDE_ANTIBIOTIC | Sulfonamide antibiotics | allergy | approved | Keep OFF (intentional dual therapy exists) |
| NSAID | Non-steroidal anti-inflammatory drugs | allergy | approved | Enable (`warning`) |
| FLUOROQUINOLONE | Fluoroquinolones | allergy | approved | Keep OFF (intentional dual therapy exists) |
| MACROLIDE | Macrolides | allergy | approved | Keep OFF (intentional dual therapy exists) |
| CARBAPENEM | Carbapenems | allergy | draft | Keep OFF (intentional dual therapy exists) |
| VKA | Vitamin K antagonists | therapeutic | draft | Enable (`warning`) |
| DOAC | Direct oral anticoagulants | therapeutic | draft | Enable (`warning`) |
| ANTIPLATELET | Antiplatelets | therapeutic | draft | Keep OFF (intentional dual therapy exists) |
| ACE_INHIBITOR | ACE inhibitors | therapeutic | draft | Enable (`warning`) |
| ARB | Angiotensin receptor blockers | therapeutic | draft | Enable (`warning`) |
| K_SPARING | Potassium-sparing diuretics | therapeutic | draft | Enable (`warning`) |
| NITRATE | Organic nitrates | therapeutic | draft | Keep OFF (intentional dual therapy exists) |
| PDE5_INHIBITOR | PDE5 inhibitors | therapeutic | draft | Keep OFF (intentional dual therapy exists) |
| MAOI | Monoamine oxidase inhibitors | therapeutic | draft | Keep OFF (intentional dual therapy exists) |
| SSRI | SSRIs | therapeutic | draft | Enable (`warning`) |
| STATIN | Statins | therapeutic | draft | Enable (`warning`) |
| OPIOID | Opioids | therapeutic | draft | Enable (`warning`) |
| BENZODIAZEPINE | Benzodiazepines | therapeutic | draft | Enable (`warning`) |
| STRONG_CYP3A4_INHIBITOR | Strong CYP3A4 inhibitors | therapeutic | draft | Keep OFF (intentional dual therapy exists) |
| TETRACYCLINE | Tetracyclines | therapeutic | draft | Keep OFF (intentional dual therapy exists) |
| THIAZIDE | Thiazide diuretics | therapeutic | draft | Keep OFF (intentional dual therapy exists) |

## 2. Congenital / Baseline Conditions (16 codes in `baseline_conditions.csv`)

| Code | Condition | Group |
|---|---|---|
| g6pd_deficiency | G6PD deficiency | Blood |
| sickle_cell_disease | Sickle cell disease | Blood |
| beta_thalassemia | Beta thalassaemia | Blood |
| haemophilia | Haemophilia A/B | Blood |
| von_willebrand_disease | von Willebrand disease | Blood |
| tpmt_nudt15_deficiency | TPMT / NUDT15 deficiency | Pharmacogenomic |
| congenital_heart_disease | Congenital heart disease | Heart |
| congenital_long_qt | Congenital Long QT | Heart |
| brugada_syndrome | Brugada syndrome | Heart |
| congenital_hypothyroidism | Congenital hypothyroidism | Endocrine |
| congenital_adrenal_hyperplasia | Congenital adrenal hyperplasia | Endocrine |
| phenylketonuria | Phenylketonuria | Metabolic |
| urea_cycle_disorder | Urea cycle disorder | Metabolic |
| cystic_fibrosis | Cystic fibrosis | Other |
| duchenne_muscular_dystrophy | Duchenne muscular dystrophy | Other |
| hereditary_angioedema | Hereditary angioedema | Other |
