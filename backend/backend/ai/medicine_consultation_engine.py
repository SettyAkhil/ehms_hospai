"""
Clinical Medicine Consultation & Formulary Recommendation Engine (HospAI)
-------------------------------------------------------------------------
Evaluates a patient's:
1. Past Vitals Trend & Baseline
2. Past Lab Reports & Clinical History (Creatinine, Allergies, Chronic conditions)
3. Current Vitals (BP, Temp, Pulse, SpO2, RR)
4. Current Symptoms & Chief Complaints

Delivers recommended prescriptions with 100% clarity:
- Generic Medicine Name (INN / Salt Composition & Strength)
- Registered Brand Names & Manufacturers (from CDCI - Common Drug Codes for India)
- Hospital Pharmacy In-Stock Formulary Match (from ItemMaster)
- Dosage, Frequency, Duration & Food Relation
- Contraindication & Safety Guard Clearance (Renal, Cardiac, Allergy, GI, Vitals)
"""

import os
import sys
import os
import json
import sqlite3
import zipfile
import re
from pathlib import Path
from typing import Dict, List, Any, Optional

# Base directories
BASE_DIR = Path(__file__).resolve().parents[3]
KNOWLEDGE_DIR = Path(os.getenv("HOSPAI_KNOWLEDGE_DIR", str(BASE_DIR / "HospAI_Clinical_Knowledge")))
CDCI_ZIP = Path(
    os.getenv(
        "CDCI_ZIP_PATH",
        str(KNOWLEDGE_DIR / "02_Lab_Codes" / "CommonDrugCodesForIndia_FlatFilePackage_downloaded-2026-11-17.zip"),
    )
)
ITEMMASTER_PATH = BASE_DIR / "ocr-backend" / "datasets" / "itemmaster_dataset.jsonl"
DB_PATH = Path(__file__).resolve().parent / "cdci_medicine_knowledge.db"


class MedicineKnowledgeDatabase:
    """Manages the indexed CDCI (Common Drug Codes for India) database and hospital formulary."""

    def __init__(self, db_path: Path = DB_PATH):
        self.db_path = db_path
        self._ensure_db()

    def _ensure_db(self):
        """Initializes SQLite database from CDCI zip and ItemMaster if not already built."""
        if self.db_path.exists() and self.db_path.stat().st_size > 1000000:
            return  # DB is ready

        print(f"[*] Initializing Clinical Medicine Knowledge Database at {self.db_path}...")
        conn = sqlite3.connect(self.db_path)
        c = conn.cursor()

        # Schema definition
        c.execute("""
            CREATE TABLE IF NOT EXISTS generics (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                substance TEXT,
                route TEXT,
                dose_form TEXT,
                role TEXT,
                indication TEXT,
                contraindication TEXT
            )
        """)
        c.execute("""
            CREATE TABLE IF NOT EXISTS brands (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                generic_id TEXT NOT NULL,
                supplier_id TEXT
            )
        """)
        c.execute("""
            CREATE TABLE IF NOT EXISTS suppliers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL
            )
        """)
        c.execute("""
            CREATE TABLE IF NOT EXISTS hospital_inventory (
                item_code TEXT PRIMARY KEY,
                item_name TEXT NOT NULL,
                generic_salt TEXT,
                manufacturer TEXT,
                category TEXT
            )
        """)

        # 1. Ingest CDCI files
        if CDCI_ZIP.exists():
            print(" -> Extracting and indexing CDCI national drug dataset...")
            with zipfile.ZipFile(CDCI_ZIP, "r") as z:
                # Suppliers
                try:
                    with z.open("CommonDrugCodesForIndia_FlatFilePackage/SupplierMaster.txt") as f:
                        f.readline()  # header
                        suppliers = [
                            tuple(line.decode("utf-8", errors="ignore").strip().split("\t")[:2])
                            for line in f if line.strip()
                        ]
                        c.executemany("INSERT OR IGNORE INTO suppliers VALUES (?, ?)", suppliers)
                except Exception as e:
                    print(f"    [!] Error reading SupplierMaster: {e}")

                # Generics
                try:
                    with z.open("CommonDrugCodesForIndia_FlatFilePackage/GenericMaster.txt") as f:
                        f.readline()
                        generics = []
                        for line in f:
                            parts = line.decode("utf-8", errors="ignore").strip().split("\t")
                            if len(parts) >= 8:
                                # id, name, substance, route, dose_form, role, indication, contraindication
                                generics.append((
                                    parts[0], parts[1], parts[2], parts[3],
                                    parts[4], parts[5], parts[6], parts[7]
                                ))
                        c.executemany("INSERT OR IGNORE INTO generics VALUES (?, ?, ?, ?, ?, ?, ?, ?)", generics)
                except Exception as e:
                    print(f"    [!] Error reading GenericMaster: {e}")

                # Brands
                try:
                    with z.open("CommonDrugCodesForIndia_FlatFilePackage/BrandMaster.txt") as f:
                        f.readline()
                        brands = []
                        for line in f:
                            parts = line.decode("utf-8", errors="ignore").strip().split("\t")
                            if len(parts) >= 5:
                                # id, name, generic_id, supplier_id
                                brands.append((parts[0], parts[1], parts[4], parts[3]))
                        c.executemany("INSERT OR IGNORE INTO brands VALUES (?, ?, ?, ?)", brands)
                except Exception as e:
                    print(f"    [!] Error reading BrandMaster: {e}")

        # 2. Ingest Hospital Item Master
        if ITEMMASTER_PATH.exists():
            print(" -> Indexing hospital formulary & inventory dataset...")
            inv_rows = []
            with open(ITEMMASTER_PATH, "r", encoding="utf-8") as f:
                for line in f:
                    try:
                        rec = json.loads(line)
                        inv_rows.append((
                            rec.get("ITEM_CD") or "",
                            rec.get("ITEM_NAME") or "",
                            rec.get("IL2_NAME") or "",
                            rec.get("MNF_NAME") or "",
                            rec.get("IL1_NAME") or ""
                        ))
                    except Exception:
                        continue
            c.executemany("INSERT OR IGNORE INTO hospital_inventory VALUES (?, ?, ?, ?, ?)", inv_rows)

        # Create Indexes for fast querying
        c.execute("CREATE INDEX IF NOT EXISTS idx_generics_name ON generics(name)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_generics_substance ON generics(substance)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_brands_generic ON brands(generic_id)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_brands_name ON brands(name)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_inv_salt ON hospital_inventory(generic_salt)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_inv_name ON hospital_inventory(item_name)")

        conn.commit()
        conn.close()
        print("[✓] Knowledge database successfully built and indexed.")

    def get_connection(self):
        return sqlite3.connect(self.db_path)

    def find_brands_for_generic(self, generic_id: str, limit: int = 4) -> List[Dict[str, str]]:
        """Returns registered Indian brand names and their manufacturers for a generic ID."""
        conn = self.get_connection()
        c = conn.cursor()
        c.execute("""
            SELECT b.name, COALESCE(s.name, 'Unknown Manufacturer')
            FROM brands b
            LEFT JOIN suppliers s ON b.supplier_id = s.id
            WHERE b.generic_id = ?
            LIMIT ?
        """, (generic_id, limit))
        results = [{"brand_name": row[0], "manufacturer": row[1]} for row in c.fetchall()]
        conn.close()
        return results

    def find_hospital_stock(self, search_terms: List[str], limit: int = 2) -> List[Dict[str, str]]:
        """Checks if hospital pharmacy has the item in inventory."""
        conn = self.get_connection()
        c = conn.cursor()
        matches = []
        for term in search_terms:
            like_term = f"%{term}%"
            c.execute("""
                SELECT item_code, item_name, manufacturer, generic_salt
                FROM hospital_inventory
                WHERE generic_salt LIKE ? OR item_name LIKE ?
                LIMIT ?
            """, (like_term, like_term, limit))
            for row in c.fetchall():
                matches.append({
                    "item_code": row[0],
                    "item_name": row[1],
                    "manufacturer": row[2],
                    "generic_composition": row[3]
                })
            if len(matches) >= limit:
                break
        conn.close()
        return matches[:limit]


# ── Consultation reference engine ─────────────────────────────────────────────
# This module holds NO clinical rules of its own. Which medicines are listed for a diagnosis comes only from approved, cited
# smartrx.treatment_option rows that the caller passes in. It never invents a dose, a frequency, a duration, a vital sign or a
# brand, and it never says a medicine is "cleared": the doctor decides.
NO_PROTOCOL_MESSAGE = "No approved guideline listing matched the recorded symptoms/diagnosis; clinician review is required."
SCREEN_NOTE = ("Screened only against the allergies and history entered. Not a clearance: "
               "the dose, the indication and the patient's other conditions are for the doctor to decide.")


def _num(value):
    """A number the caller actually sent, else None (a missing vital is never filled in)."""
    try:
        return float(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


class ClinicalMedicineConsultationEngine:
    """Lists approved guideline options for the doctor and screens them against the recorded history."""

    def __init__(self, db: MedicineKnowledgeDatabase):
        self.db = db

    def evaluate_consultation(
        self,
        past_vitals: List[Dict[str, Any]],
        past_reports: List[Dict[str, Any]],
        past_diagnoses: List[str],
        allergies: List[str],
        current_vitals: Dict[str, Any],
        current_symptoms: str,
        treatment_options: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        temp_f = _num(current_vitals.get("temp_f"))
        systolic_bp = _num(current_vitals.get("bp_sys"))
        diastolic_bp = _num(current_vitals.get("bp_dia"))

        max_creatinine = 0.0
        for rep in past_reports:
            val = str(rep.get("value", ""))
            name = str(rep.get("test_name", "")).lower()
            if "creatinine" in name:
                num_match = re.search(r"(\d+(\.\d+)?)", val)
                if num_match:
                    max_creatinine = max(max_creatinine, float(num_match.group(1)))

        diagnoses_lower = [d.lower() for d in past_diagnoses]
        has_renal_impairment = max_creatinine >= 1.5 or any("ckd" in d or "renal" in d for d in diagnoses_lower)
        has_hypertension = (systolic_bp is not None and systolic_bp >= 140) or (diastolic_bp is not None and diastolic_bp >= 90) or any("hypertension" in d for d in diagnoses_lower)
        is_febrile = temp_f is not None and temp_f >= 99.5
        cleaned_allergies = [a.lower().strip() for a in allergies if a and a.strip()]

        safety_audit = []
        if has_renal_impairment:
            safety_audit.append(f"RENAL: serum creatinine {max_creatinine:.1f} mg/dL or CKD recorded. Check each medicine for renal dose adjustment.")
        if has_hypertension:
            safety_audit.append("BLOOD PRESSURE: elevated or hypertension recorded. Check each medicine for its effect on blood pressure.")
        if cleaned_allergies:
            safety_audit.append(f"ALLERGY: recorded {', '.join(allergies)}. Matching medicines are withheld from this list.")
        else:
            safety_audit.append("ALLERGY: none recorded. That is not the same as confirmed none; ask the patient.")

        options = list(treatment_options or [])
        suggested_medications = []
        withheld = []
        for opt in options:
            drug = (opt.get("drug") or "").strip()
            if not drug:
                continue
            if opt.get("role") == "avoid":
                safety_audit.append(f"GUIDELINE SAYS AVOID: {drug}" + (f" ({opt['note']})" if opt.get("note") else ""))
                continue
            if any(al and (al in drug.lower() or drug.lower() in al) for al in cleaned_allergies):
                withheld.append(drug)
                safety_audit.append(f"WITHHELD: {drug} matches a recorded allergy.")
                continue

            conn = self.db.get_connection()
            try:
                row = conn.cursor().execute(
                    "SELECT id, name FROM generics WHERE name LIKE ? ORDER BY (CASE WHEN name NOT LIKE '% and %' THEN 0 ELSE 1 END), LENGTH(name) ASC LIMIT 1",
                    (f"%{drug}%",),
                ).fetchone()
            finally:
                conn.close()
            brands = self.db.find_brands_for_generic(row[0], limit=4) if row else []
            stock = self.db.find_hospital_stock([drug.lower()], limit=2)
            suggested_medications.append({
                "clinical_role": (opt.get("role") or "").replace("_", " "),
                "generic_name": row[1] if row else drug,
                "salt_molecule": drug,
                "strength_and_form": "",
                "dosage_frequency": "",
                "duration": "",
                "national_brands": brands,
                "hospital_pharmacy_stock": stock,
                "rationale": opt.get("note") or "",
                "evidence": {"source_name": opt.get("source_name"), "source_page": opt.get("source_page"), "provenance": opt.get("provenance")},
                "safety_status": SCREEN_NOTE,
            })

        if not options:
            safety_audit.append(NO_PROTOCOL_MESSAGE)

        return {
            "provisional_diagnosis": sorted({o.get("diagnosis") for o in options if o.get("diagnosis")}),
            "patient_context_evaluated": {
                "current_vitals": current_vitals,
                "fever_detected": is_febrile,
                "hypertension_detected": has_hypertension,
                "renal_impairment_detected": has_renal_impairment,
                "active_allergies": allergies,
            },
            "safety_guards": safety_audit,
            "withheld_for_allergy": withheld,
            "medication_suggestions": suggested_medications,
        }


def format_consultation_output(result: Dict[str, Any]) -> str:
    """Formats the clinical consultation recommendation for doctor display."""
    lines = []
    lines.append("=" * 82)
    lines.append("🏥 HOSP-AI CLINICAL DECISION SUPPORT & PRESCRIPTION SUGGESTION ENGINE")
    lines.append("=" * 82)
    lines.append(f"\n📋 PROVISIONAL ASSESSMENT: {', '.join(result['provisional_diagnosis'])}")

    lines.append("\n🩺 PATIENT SAFETY & VITALS EVALUATION:")
    for guard in result["safety_guards"]:
        lines.append(f"  {guard}")
    if not result["safety_guards"]:
        lines.append("  Nothing in the entered history triggered a screen. This is not a clearance.")

    lines.append("\n" + "-" * 82)
    lines.append("💊 EVIDENCE-BASED MEDICINE RECOMMENDATIONS (GENERIC vs BRAND CLARITY)")
    lines.append("-" * 82)

    for i, med in enumerate(result["medication_suggestions"], 1):
        lines.append(f"\n[{i}] {med['clinical_role'].upper()}")
        lines.append(f"    ├─ 🧪 GENERIC NAME (Salt/Molecule): {med['generic_name']}")
        lines.append(f"    ├─ 🕒 SIG / DOSAGE:               {med['strength_and_form']} | {med['dosage_frequency']} | Duration: {med['duration']}")
        lines.append(f"    ├─ 💡 CLINICAL RATIONALE:         {med['rationale']}")
        lines.append(f"    ├─ 🛡️ SAFETY SCREEN:              {med['safety_status']}")

        # National Brands Display
        lines.append("    ├─ 🏷️ REGISTERED INDIAN BRANDS (CDCI National Drug Catalogue):")
        if med["national_brands"]:
            for b in med["national_brands"]:
                lines.append(f"    │    • {b['brand_name']}  (Mfg: {b['manufacturer']})")
        else:
            lines.append("    │    • No commercial brand mapped.")

        # Hospital Pharmacy Stock
        lines.append("    └─ 🏥 IN-HOUSE PHARMACY FORMULARY (Hospital ItemMaster):")
        if med["hospital_pharmacy_stock"]:
            for inv in med["hospital_pharmacy_stock"]:
                lines.append(f"         ✓ {inv['item_code']}: {inv['item_name']} [Mfg: {inv['manufacturer']}]")
        else:
            lines.append("         ℹ️ No direct batch match in local inventory; order via generic substitute.")

    lines.append("\n" + "=" * 82)
    return "\n".join(lines)
