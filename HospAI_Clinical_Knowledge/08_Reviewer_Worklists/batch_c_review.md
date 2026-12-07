# SmartRx Batch C — Prioritized Drug Interactions

Reduced **677** draft interaction rows down to **106** clinically significant, deduplicated pairs (47 curated + 59 high-risk label candidates).

## Curated High-Severity Pairs

| Pair | Severity | Mechanism | Recommendation |
|---|---|---|---|
| warfarin + NSAID | warning | Additive bleeding risk; GI mucosal injury | Avoid if possible; use paracetamol for analgesia. If unavoidable, add gastroprotection and monitor INR closely. |
| warfarin + aspirin | warning | Additive bleeding risk | Combine only with a clear indication (e.g. mechanical valve); monitor for bleeding. |
| warfarin + ciprofloxacin | warning | Reduced warfarin clearance | Check INR within 3-5 days of starting; consider dose adjustment. |
| warfarin + levofloxacin | warning | Raised INR | Monitor INR closely. |
| warfarin + metronidazole | warning | CYP2C9 inhibition | Avoid, or reduce warfarin dose and monitor INR within 3 days. |
| warfarin + fluconazole | warning | CYP2C9 inhibition | Reduce warfarin dose and monitor INR closely. |
| warfarin + sulfamethoxazole | warning | CYP2C9 inhibition and protein-binding displacement | Avoid if possible; otherwise monitor INR closely. |
| warfarin + clarithromycin | warning | Raised INR | Monitor INR; consider an alternative antibiotic. |
| warfarin + amiodarone | warning | CYP2C9 inhibition | Reduce warfarin dose by about a third to a half and monitor INR. |
| warfarin + rifampicin | warning | CYP induction | Monitor INR frequently; the warfarin dose often needs to be increased. |
| DOAC + NSAID | warning | Additive bleeding risk | Avoid if possible; use paracetamol. |
| DOAC + ANTIPLATELET | warning | Additive bleeding risk | Use only with a clear indication and review the duration. |
| rivaroxaban + STRONG_CYP3A4_INHIBITOR | warning | CYP3A4/P-gp inhibition raises exposure | Avoid the combination. |
| apixaban + STRONG_CYP3A4_INHIBITOR | warning | CYP3A4/P-gp inhibition raises exposure | Avoid the combination or reduce the apixaban dose per the label. |
| ACE_INHIBITOR + ARB | warning | Dual renin-angiotensin blockade | Avoid dual RAAS blockade. |
| ACE_INHIBITOR + K_SPARING | warning | Reduced potassium excretion | Check potassium and renal function within a week, then regularly. |
| ARB + K_SPARING | warning | Reduced potassium excretion | Check potassium and renal function within a week, then regularly. |
| ACE_INHIBITOR + potassium chloride | warning | Reduced potassium excretion | Monitor serum potassium. |
| ARB + potassium chloride | warning | Reduced potassium excretion | Monitor serum potassium. |
| K_SPARING + potassium chloride | warning | Additive hyperkalaemia | Avoid unless potassium is closely monitored. |
| NITRATE + PDE5_INHIBITOR | critical | Additive vasodilation (cGMP) | Do not co-prescribe. Allow at least 24 h (sildenafil/vardenafil) or 48 h (tadalafil) after the PDE5 inhibitor before any nitrate. |
| MAOI + SSRI | critical | Serotonin syndrome | Do not co-prescribe; observe a washout period (about 2 weeks, 5 weeks after fluoxetine). |
| MAOI + tramadol | critical | Serotonin syndrome / seizures | Do not co-prescribe. |
| MAOI + pethidine | critical | Serotonin syndrome / hypertensive crisis | Do not co-prescribe. |
| linezolid + SSRI | warning | Weak MAO inhibition | Avoid if possible; if essential, monitor closely for serotonin toxicity. |
| SSRI + tramadol | warning | Serotonin syndrome; lowered seizure threshold | Prefer an alternative analgesic or monitor closely. |
| BENZODIAZEPINE + OPIOID | warning | Additive CNS and respiratory depression | Avoid unless alternatives are inadequate; use the lowest doses and shortest duration; monitor sedation and breathing. |
| simvastatin + STRONG_CYP3A4_INHIBITOR | critical | CYP3A4 inhibition raises statin exposure | Withhold simvastatin during the interacting course or choose a non-CYP3A4 statin (e.g. rosuvastatin, pravastatin). |
| lovastatin + STRONG_CYP3A4_INHIBITOR | critical | CYP3A4 inhibition raises statin exposure | Withhold lovastatin during the interacting course. |
| simvastatin + gemfibrozil | critical | Additive myopathy risk | Avoid; use fenofibrate if a fibrate is needed. |
| atorvastatin + clarithromycin | warning | CYP3A4 inhibition | Limit the atorvastatin dose or withhold it during the antibiotic course. |
| methotrexate + NSAID | warning | Reduced renal clearance of methotrexate | Avoid with high-dose methotrexate; monitor blood counts and renal function with low-dose. |
| methotrexate + sulfamethoxazole | critical | Additive antifolate effect; reduced clearance | Avoid the combination. |
| methotrexate + trimethoprim | critical | Additive antifolate effect | Avoid the combination. |
| clopidogrel + omeprazole | warning | CYP2C19 inhibition reduces activation | Use pantoprazole instead, or stop the PPI if not needed. |
| clopidogrel + esomeprazole | warning | CYP2C19 inhibition reduces activation | Use pantoprazole instead. |
| digoxin + amiodarone | warning | Reduced digoxin clearance | Reduce the digoxin dose by about half and monitor levels. |
| digoxin + verapamil | warning | Reduced digoxin clearance; AV block | Reduce the digoxin dose and monitor levels and heart rate. |
| theophylline + ciprofloxacin | warning | CYP1A2 inhibition | Reduce the theophylline dose or use another antibiotic; monitor levels. |
| theophylline + clarithromycin | warning | CYP3A4 inhibition | Monitor theophylline levels. |
| lithium + NSAID | warning | Reduced renal lithium clearance | Avoid or monitor lithium levels closely. |
| lithium + ACE_INHIBITOR | warning | Reduced renal lithium clearance | Monitor lithium levels and renal function. |
| lithium + THIAZIDE | warning | Reduced renal lithium clearance | Avoid, or reduce the lithium dose and monitor levels. |
| carbamazepine + clarithromycin | warning | CYP3A4 inhibition | Avoid or monitor carbamazepine levels. |
| phenytoin + fluconazole | warning | CYP2C9 inhibition | Monitor phenytoin levels and adjust the dose. |
| tizanidine + ciprofloxacin | critical | CYP1A2 inhibition | Do not co-prescribe. |
| azathioprine + allopurinol | warning | Xanthine oxidase inhibition | Reduce the azathioprine dose to about a quarter and monitor blood counts. |

## High-Risk Label Candidates (Filtered by Clinical Harm Keywords)

| Pair | Excerpt |
|---|---|
| Almotriptan malate + Ergotamine | Concomitant administration with ergotamine, ergotamine derivatives (including methysergide) and other 5-HT1B/1D agonists is contraindicated due to the potential risk of a serotonin |
| Almotriptan malate + Methysergide | Concomitant administration with ergotamine, ergotamine derivatives (including methysergide) and other 5-HT1B/1D agonists is contraindicated due to the potential risk of a serotonin |
| Apixaban + NSAID | Apixaban should be used with caution when coadministered with SSRIs/SNRIs, NSAIDs, ASA and/or P2Y12 inhibitors because these medicinal products typically increase the bleeding risk |
| Cefpodoxime + Acyclovir | Increase risk of nephrotoxicity when Acetylsalicylic acid/ Acyclovir/ Alclofenac/ is combined with Cefpodoxime. |
| Clindamycin + Acenocoumarol | Increased coagulation tests (PT/INR) and/or bleeding, have been reported in patients treated with clindamycin in combination with a vitamin K antagonist (e.g., warfarin, acenocouma |
| Clindamycin + Warfarin sodium | Increased coagulation tests (PT/INR) and/or bleeding, have been reported in patients treated with clindamycin in combination with a vitamin K antagonist (e.g., warfarin, acenocouma |
| Eltrombopag olamine + Eltrombopag | If Eltrombopag is administered in combination with interferon and ribavirin in patients with chronic hepatitis C may cause hepatotoxicity or may increase the risk of hepatic decomp |
| Eltrombopag olamine + Interferon | If Eltrombopag is administered in combination with interferon and ribavirin in patients with chronic hepatitis C may cause hepatotoxicity or may increase the risk of hepatic decomp |
| Eltrombopag olamine + Ribavirin | If Eltrombopag is administered in combination with interferon and ribavirin in patients with chronic hepatitis C may cause hepatotoxicity or may increase the risk of hepatic decomp |
| Hydroxyzine pamoate + Prucalopride | prucalopride), some medicines used in cancer (e.g., toremifene, vandetanib)] increase the risk of cardiac arrhythmia. |
| Hydroxyzine pamoate + Toremifene | prucalopride), some medicines used in cancer (e.g., toremifene, vandetanib)] increase the risk of cardiac arrhythmia. |
| Hydroxyzine pamoate + Vandetanib | prucalopride), some medicines used in cancer (e.g., toremifene, vandetanib)] increase the risk of cardiac arrhythmia. |
| Medroxyprogesterone + Carbamazepine | John's wort, drugs used to treat seizures such as barbiturates, carbamazepine, felbamate, phenytoin, primidone, topiramate, HIV drugs such as nelfinavir, nevirapine, ritonavir, amo |
| Medroxyprogesterone + Felbamate | John's wort, drugs used to treat seizures such as barbiturates, carbamazepine, felbamate, phenytoin, primidone, topiramate, HIV drugs such as nelfinavir, nevirapine, ritonavir, amo |
| Medroxyprogesterone + Nelfinavir | John's wort, drugs used to treat seizures such as barbiturates, carbamazepine, felbamate, phenytoin, primidone, topiramate, HIV drugs such as nelfinavir, nevirapine, ritonavir, amo |
| Medroxyprogesterone + Nevirapine | John's wort, drugs used to treat seizures such as barbiturates, carbamazepine, felbamate, phenytoin, primidone, topiramate, HIV drugs such as nelfinavir, nevirapine, ritonavir, amo |
| Medroxyprogesterone + Phenytoin | John's wort, drugs used to treat seizures such as barbiturates, carbamazepine, felbamate, phenytoin, primidone, topiramate, HIV drugs such as nelfinavir, nevirapine, ritonavir, amo |
| Medroxyprogesterone + Primidone | John's wort, drugs used to treat seizures such as barbiturates, carbamazepine, felbamate, phenytoin, primidone, topiramate, HIV drugs such as nelfinavir, nevirapine, ritonavir, amo |
| Medroxyprogesterone + Ritonavir | John's wort, drugs used to treat seizures such as barbiturates, carbamazepine, felbamate, phenytoin, primidone, topiramate, HIV drugs such as nelfinavir, nevirapine, ritonavir, amo |
| Medroxyprogesterone + Topiramate | John's wort, drugs used to treat seizures such as barbiturates, carbamazepine, felbamate, phenytoin, primidone, topiramate, HIV drugs such as nelfinavir, nevirapine, ritonavir, amo |
| Mesalamine + NSAID | The concurrent use of mesalamine with known nephrotoxic agents, including non-steroidal anti-inflammatory drugs (NSAIDs), may increase the risk of nephrotoxicity. |
| Methylprednisolone + Aldesleukin | Some drug  that may interact with this drug include  aldesleukin, mifepristone, other drugs that can also cause bleeding/bruising including antiplatelet drugs such as clopidogrel,  |
| Methylprednisolone + Aspirin | Some drug  that may interact with this drug include  aldesleukin, mifepristone, other drugs that can also cause bleeding/bruising including antiplatelet drugs such as clopidogrel,  |
| Methylprednisolone + Blood | Some drug  that may interact with this drug include  aldesleukin, mifepristone, other drugs that can also cause bleeding/bruising including antiplatelet drugs such as clopidogrel,  |
| Methylprednisolone + Celecoxib | Some drug  that may interact with this drug include  aldesleukin, mifepristone, other drugs that can also cause bleeding/bruising including antiplatelet drugs such as clopidogrel,  |
| Methylprednisolone + Clopidogrel | Some drug  that may interact with this drug include  aldesleukin, mifepristone, other drugs that can also cause bleeding/bruising including antiplatelet drugs such as clopidogrel,  |
| Methylprednisolone + Ibuprofen | Some drug  that may interact with this drug include  aldesleukin, mifepristone, other drugs that can also cause bleeding/bruising including antiplatelet drugs such as clopidogrel,  |
| Methylprednisolone + Mifepristone | Some drug  that may interact with this drug include  aldesleukin, mifepristone, other drugs that can also cause bleeding/bruising including antiplatelet drugs such as clopidogrel,  |
| Methylprednisolone + NSAID | Some drug  that may interact with this drug include  aldesleukin, mifepristone, other drugs that can also cause bleeding/bruising including antiplatelet drugs such as clopidogrel,  |
| Quetiapine + THIAZIDE | thiazide diuretics (hypokalaemia), as they increase the risk of malignant arrhythmia. |
| Remifentanil + BENZODIAZEPINE | Concomitant use of Remifentanil and sedative medicines such as benzodiazepines or related drugs increases the risk of drowsiness, respiratory depression. |
| Remifentanil + Gabapentin | The concomitant use of opioids and drugs used to treat epilepsy, nerve pain or anxiety (gabapentin and pregabalin) increases the risk of opioid overdose, respiratory depression. |
| Remifentanil + OPIOID | The concomitant use of opioids and drugs used to treat epilepsy, nerve pain or anxiety (gabapentin and pregabalin) increases the risk of opioid overdose, respiratory depression. |
| Remifentanil + Pregabalin | The concomitant use of opioids and drugs used to treat epilepsy, nerve pain or anxiety (gabapentin and pregabalin) increases the risk of opioid overdose, respiratory depression. |
| Remifentanil + Sedative | Concomitant use of Remifentanil and sedative medicines such as benzodiazepines or related drugs increases the risk of drowsiness, respiratory depression. |
| Remogliflozin etabonate + Glimepiride | Increased risk of hypoglycaemia is known when sulfonylurea such as glimepiride is co-administered with sodium-glucose co-transporter 2 (SGLT2) inhibitors. |
| Riociguat + Nitric oxide | Co-administration of Riociguat with nitrates or nitric oxide donors (such as amyl nitrite) in any form is contraindicated. |
| Riociguat + Sodium nitrite | Co-administration of Riociguat with nitrates or nitric oxide donors (such as amyl nitrite) in any form is contraindicated. |
| Semaglutide + Amiodarone | The risk or severity of hypoglycemia can be increased when Amiodarone, Desvenlafaxine, Diltiazem, Dulaglutide, Duloxetine is combined with Semaglutide but severity of hyperglycemia |
| Semaglutide + Desonide | The risk or severity of hypoglycemia can be increased when Amiodarone, Desvenlafaxine, Diltiazem, Dulaglutide, Duloxetine is combined with Semaglutide but severity of hyperglycemia |
| Semaglutide + Desvenlafaxine | The risk or severity of hypoglycemia can be increased when Amiodarone, Desvenlafaxine, Diltiazem, Dulaglutide, Duloxetine is combined with Semaglutide but severity of hyperglycemia |
| Semaglutide + Dexamethasone | The risk or severity of hypoglycemia can be increased when Amiodarone, Desvenlafaxine, Diltiazem, Dulaglutide, Duloxetine is combined with Semaglutide but severity of hyperglycemia |
| Semaglutide + Diltiazem | The risk or severity of hypoglycemia can be increased when Amiodarone, Desvenlafaxine, Diltiazem, Dulaglutide, Duloxetine is combined with Semaglutide but severity of hyperglycemia |
| Semaglutide + Dulaglutide | The risk or severity of hypoglycemia can be increased when Amiodarone, Desvenlafaxine, Diltiazem, Dulaglutide, Duloxetine is combined with Semaglutide but severity of hyperglycemia |
| Semaglutide + Duloxetine | The risk or severity of hypoglycemia can be increased when Amiodarone, Desvenlafaxine, Diltiazem, Dulaglutide, Duloxetine is combined with Semaglutide but severity of hyperglycemia |
| Sugammadex + Acenocoumarol | The risk or severity of bleeding and hemorrhage can be increased when drugs like Dabigatran or Acenocoumarol or Ticagrelor etc. |
| Sugammadex + Dabigatran etexilate | The risk or severity of bleeding and hemorrhage can be increased when drugs like Dabigatran or Acenocoumarol or Ticagrelor etc. |
| Sugammadex + Ticagrelor | The risk or severity of bleeding and hemorrhage can be increased when drugs like Dabigatran or Acenocoumarol or Ticagrelor etc. |
| Sulfacetamide + Acenocoumarol | Drug used for Blood clots like Acenocoumarol, Azathioprine is used in the prevention of organ rejection in transplant patients and rheumatoid arthritis, Epilepsy/Seizures drug-like |
| Sulfacetamide + Azathioprine | Drug used for Blood clots like Acenocoumarol, Azathioprine is used in the prevention of organ rejection in transplant patients and rheumatoid arthritis, Epilepsy/Seizures drug-like |
| Sulfacetamide + Blood | Drug used for Blood clots like Acenocoumarol, Azathioprine is used in the prevention of organ rejection in transplant patients and rheumatoid arthritis, Epilepsy/Seizures drug-like |
| Sulfacetamide + Fosphenytoin sodium | Drug used for Blood clots like Acenocoumarol, Azathioprine is used in the prevention of organ rejection in transplant patients and rheumatoid arthritis, Epilepsy/Seizures drug-like |
| Sulfacetamide + Mercaptopurine | Drug used for Blood clots like Acenocoumarol, Azathioprine is used in the prevention of organ rejection in transplant patients and rheumatoid arthritis, Epilepsy/Seizures drug-like |
| Triamcinolone acetonide + Aldesleukin | Some drugs that may interact with this drug are aldesleukin, mifepristone, other drugs that can cause bleeding/bruising including antiplatelet drugs such as clopidogrel, NSAIDs suc |
| Triamcinolone acetonide + Aspirin | Aspirin can increase the risk of bleeding when used with this medication. |
| Triamcinolone acetonide + Blood | Some drugs that may interact with this drug are aldesleukin, mifepristone, other drugs that can cause bleeding/bruising including antiplatelet drugs such as clopidogrel, NSAIDs suc |
| Triamcinolone acetonide + Clopidogrel | Some drugs that may interact with this drug are aldesleukin, mifepristone, other drugs that can cause bleeding/bruising including antiplatelet drugs such as clopidogrel, NSAIDs suc |
| Triamcinolone acetonide + Mifepristone | Some drugs that may interact with this drug are aldesleukin, mifepristone, other drugs that can cause bleeding/bruising including antiplatelet drugs such as clopidogrel, NSAIDs suc |
| Triamcinolone acetonide + NSAID | Some drugs that may interact with this drug are aldesleukin, mifepristone, other drugs that can cause bleeding/bruising including antiplatelet drugs such as clopidogrel, NSAIDs suc |
