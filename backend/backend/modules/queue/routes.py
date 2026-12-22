from flask import Blueprint, jsonify, request
from shared.session_auth import require_permissions
from shared.hospital import current_hospital_id
from shared.responses import rows_to_dicts
from utils.database import get_connection, list_appointments, assign_op_doctor

queue_bp = Blueprint("queue", __name__)


@queue_bp.route("/api/queue", methods=["GET"])
@require_permissions("op.read")
def get_queue():
    appointments = list_appointments(
        appointment_date=request.args.get("date"),
        visit_type="OP",
        doctor_name=request.args.get("doctor_name"),
        hospital_id=current_hospital_id(),
    )
    queue = rows_to_dicts([item for item in appointments if item.get("status") in ("scheduled", "checked_in", "in_consultation")])
    _attach_latest_vitals(queue)
    return jsonify({"queue": queue})


def _attach_latest_vitals(queue):
    """The nurse's latest reading for each visit, so the doctor's screen shows what was recorded at another desk.

    Before this the queue carried the visit but not its vitals: a doctor's browser that already held the visit never learned
    the vitals had been taken. Nothing is invented: a visit with no reading simply has no `vitals`.
    """
    patient_ids = sorted({row.get("patient_id") for row in queue if row.get("patient_id")})
    if not patient_ids:
        return
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT DISTINCT ON (patient_id, encounter_id)
                   patient_id, encounter_id, bp, pulse, temperature, spo2, respiratory_rate, weight, notes, recorded_by, created_at
            FROM patient_vitals
            WHERE patient_id = ANY(?)
            ORDER BY patient_id, encounter_id, created_at DESC, id DESC
            """,
            (patient_ids,),
        )
        found = rows_to_dicts(cur.fetchall())
    by_visit = {(v["patient_id"], v["encounter_id"]): v for v in found}
    latest_for_patient = {}
    for v in found:
        if v["patient_id"] not in latest_for_patient or str(v["created_at"]) > str(latest_for_patient[v["patient_id"]]["created_at"]):
            latest_for_patient[v["patient_id"]] = v
    for row in queue:
        reading = by_visit.get((row.get("patient_id"), row.get("encounter_id"))) if row.get("encounter_id") is not None else None
        if reading is None and row.get("encounter_id") is None:
            reading = latest_for_patient.get(row.get("patient_id"))
        if reading and any(reading.get(k) for k in ("bp", "pulse", "temperature", "spo2", "weight")):
            row["vitals"] = {
                "bp": reading.get("bp"), "pulse": reading.get("pulse"), "temperature": reading.get("temperature"),
                "spo2": reading.get("spo2"), "respiratory_rate": reading.get("respiratory_rate"), "weight": reading.get("weight"),
                "notes": reading.get("notes"), "recorded_by": reading.get("recorded_by"),
                "recorded_at": str(reading.get("created_at") or ""),
            }


@queue_bp.post("/api/queue/<int:appointment_id>/assign")
@require_permissions("patients.appointments.write")
def assign_queue_patient(appointment_id):
    doctor_name = (request.get_json(force=True) or {}).get("doctor_name")
    if not doctor_name:
        return jsonify({"error": "doctor_name is required"}), 400
    result = assign_op_doctor(appointment_id, doctor_name, hospital_id=current_hospital_id())
    if result == "not_found":
        return jsonify({"error": "Queue entry not found"}), 404
    if result != "ok":
        return jsonify({"error": result}), 409
    return jsonify({"status": "ok", "doctor_name": doctor_name})
