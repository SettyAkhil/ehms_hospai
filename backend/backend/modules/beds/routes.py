import logging
from flask import Blueprint, g, jsonify, request

from shared.session_auth import require_permissions
from shared.hospital import current_hospital_id
from shared.audit import log_audit_event
from shared.responses import validate_required_fields
from utils.database import (
    link_er_requests_to_assignment,
    create_bed,
    create_beds_range,
    delete_bed,
    find_active_bed_for_patient,
    get_bed,
    get_discharge_checklist,
    list_beds,
    list_discharged_patients,
    assign_patient_to_bed,
    release_bed,
    transfer_bed,
    update_bed,
)

beds_bp = Blueprint("beds", __name__)


def _is_unique_violation(exc):
    message = str(exc).lower()
    return "unique" in message or "duplicate key" in message

BED_TYPES = ("General", "ICU", "Private", "Semi-Private")
# Sane ceiling on a single bulk-add call -- a real room-sized batch (even a
# large 40-60 bed general ward) fits well under this; anything bigger is
# almost certainly a typo in the bed number range.
MAX_BULK_BEDS = 200


@beds_bp.get("/api/beds")
@require_permissions("beds.read")
def beds_list():
    hospital_id = current_hospital_id()
    all_beds = list_beds(hospital_id)
    total_all = len(all_beds)
    occupied = sum(1 for bed in all_beds if bed["status"] == "Occupied")
    maintenance = sum(1 for bed in all_beds if bed["status"] == "Maintenance")
    available = total_all - occupied - maintenance

    search = (request.args.get("search") or "").strip().lower()
    ward = (request.args.get("ward") or "").strip().lower()
    status_filter = (request.args.get("status") or "").strip().lower()

    filtered = all_beds
    if ward and ward != "all":
        filtered = [b for b in filtered if (b.get("ward") or "").lower() == ward]
    if status_filter and status_filter != "all":
        filtered = [b for b in filtered if (b.get("status") or "").lower() == status_filter]
    if search:
        filtered = [
            b
            for b in filtered
            if search in str(b.get("bed_no") or "").lower()
            or search in str(b.get("room_no") or "").lower()
            or search in str(b.get("ward") or "").lower()
            or search in str(b.get("patient_name") or "").lower()
            or search in str(b.get("patient_umr") or "").lower()
        ]

    total_filtered = len(filtered)
    page_raw = request.args.get("page")
    limit_raw = request.args.get("limit")
    if page_raw is not None or limit_raw is not None:
        try:
            page = max(1, int(page_raw or 1))
            limit = max(1, min(200, int(limit_raw or 25)))
        except (TypeError, ValueError):
            page, limit = 1, 25
        start = (page - 1) * limit
        paged_beds = filtered[start : start + limit]
    else:
        page = 1
        limit = total_filtered or 25
        paged_beds = filtered

    return jsonify(
        {
            "beds": paged_beds,
            "total": total_filtered,
            "page": page,
            "limit": limit,
            "summary": {
                "total": total_all,
                "available": available,
                "occupied": occupied,
                "maintenance": maintenance,
            },
        }
    )


@beds_bp.post("/api/beds")
@require_permissions("beds.write")
def beds_create():
    payload = request.get_json(silent=True) or {}
    error = validate_required_fields(payload, ["ward", "room_no", "bed_no"])
    if error:
        return error

    bed_type = (payload.get("bed_type") or "General").strip()
    if bed_type not in BED_TYPES:
        bed_type = "General"
    daily_rate = payload.get("daily_rate")
    try:
        daily_rate = float(daily_rate) if daily_rate not in (None, "") else None
    except (TypeError, ValueError):
        return jsonify({"error": "daily_rate must be a number"}), 400
    # The room charge is set by the hospital when beds are added; there is no built-in default.
    if daily_rate is None or daily_rate <= 0:
        return jsonify({"error": "Enter the daily room charge for these beds (a number above 0)."}), 400

    hospital_id = current_hospital_id()
    try:
        bed_id = create_bed(
            hospital_id,
            payload["ward"].strip(),
            payload["room_no"].strip(),
            payload["bed_no"].strip(),
            bed_type,
            daily_rate=daily_rate,
        )
    except Exception as exc:
        # Almost always the (hospital_id, ward, room_no, bed_no) unique index --
        # a friendlier message than a raw constraint-violation string.
        if "unique" in str(exc).lower() or "duplicate" in str(exc).lower():
            return (
                jsonify(
                    {
                        "error": (
                            f"Bed {payload['bed_no']} already exists in "
                            f"{payload['ward']} / Room {payload['room_no']}."
                        )
                    }
                ),
                409,
            )
        raise

    log_audit_event(
        "create", "bed_master", str(bed_id),
        {"ward": payload["ward"], "room_no": payload["room_no"], "bed_no": payload["bed_no"]},
    )
    return jsonify({"id": bed_id}), 201


@beds_bp.post("/api/beds/bulk")
@require_permissions("beds.write")
def beds_bulk_create():
    """Adds a whole numbered range of beds to one room in a single action --
    e.g. from_bed=1, to_bed=20 creates 20 beds -- instead of adding each bed
    one at a time. Numbers that already exist in that ward/room are skipped,
    not treated as an error, so this is also safe to re-run to top up a room."""
    payload = request.get_json(silent=True) or {}
    error = validate_required_fields(payload, ["ward", "room_no", "from_bed", "to_bed"])
    if error:
        return error

    try:
        from_bed = int(payload["from_bed"])
        to_bed = int(payload["to_bed"])
    except (TypeError, ValueError):
        return jsonify({"error": "from_bed and to_bed must be numbers"}), 400
    if from_bed < 1 or to_bed < from_bed:
        return jsonify({"error": "to_bed must be greater than or equal to from_bed"}), 400
    if to_bed - from_bed + 1 > MAX_BULK_BEDS:
        return jsonify({"error": f"Can't add more than {MAX_BULK_BEDS} beds at once."}), 400

    bed_type = (payload.get("bed_type") or "General").strip()
    if bed_type not in BED_TYPES:
        bed_type = "General"
    daily_rate = payload.get("daily_rate")
    try:
        daily_rate = float(daily_rate) if daily_rate not in (None, "") else None
    except (TypeError, ValueError):
        return jsonify({"error": "daily_rate must be a number"}), 400
    # The room charge is set by the hospital when beds are added; there is no built-in default.
    if daily_rate is None or daily_rate <= 0:
        return jsonify({"error": "Enter the daily room charge for these beds (a number above 0)."}), 400

    hospital_id = current_hospital_id()
    result = create_beds_range(
        hospital_id,
        payload["ward"].strip(),
        payload["room_no"].strip(),
        bed_type,
        from_bed,
        to_bed,
        daily_rate=daily_rate,
    )
    log_audit_event(
        "create",
        "bed_master",
        None,
        {
            "ward": payload["ward"],
            "room_no": payload["room_no"],
            "created_count": len(result["created"]),
            "skipped_count": len(result["skipped"]),
        },
    )
    return (
        jsonify(
            {
                "created_count": len(result["created"]),
                "skipped_count": len(result["skipped"]),
                "skipped": result["skipped"],
            }
        ),
        201,
    )


@beds_bp.put("/api/beds/<int:bed_id>")
@require_permissions("beds.write")
def beds_update(bed_id):
    hospital_id = current_hospital_id()
    payload = request.get_json(silent=True) or {}

    fields = {}
    for key in ("ward", "room_no", "bed_no"):
        if payload.get(key):
            fields[key] = payload[key].strip()
    if payload.get("bed_type") and payload["bed_type"] in BED_TYPES:
        fields["bed_type"] = payload["bed_type"]
    if payload.get("daily_rate") not in (None, ""):
        try:
            fields["daily_rate"] = float(payload["daily_rate"])
        except (TypeError, ValueError):
            return jsonify({"error": "daily_rate must be a number"}), 400
    if payload.get("status") in ("Available", "Maintenance"):
        # "Occupied" is only ever set by /assign -- setting it directly here
        # would desync bed_master from the bed_allocations row that's
        # supposed to be the source of truth for who's actually in the bed.
        bed = get_bed(bed_id, hospital_id)
        if bed and bed["status"] == "Occupied":
            return (
                jsonify({"error": "Release this bed's current patient before changing its status."}),
                400,
            )
        fields["status"] = payload["status"]

    if not fields:
        return jsonify({"error": "Nothing to update"}), 400

    expected_version = payload.get("version")
    try:
        updated = update_bed(bed_id, hospital_id, expected_version=expected_version, **fields)
    except ValueError as exc:
        if str(exc) == "conflict":
            return (
                jsonify(
                    {
                        "error": "Bed record was modified by another user. Refresh and try again.",
                        "code": "VERSION_CONFLICT",
                    }
                ),
                409,
            )
        raise
    if not updated:
        return jsonify({"error": "Bed not found"}), 404

    log_audit_event("update", "bed_master", str(bed_id), fields)
    return jsonify({"success": True})


@beds_bp.delete("/api/beds/<int:bed_id>")
@require_permissions("beds.write")
def beds_delete(bed_id):
    hospital_id = current_hospital_id()
    deleted = delete_bed(bed_id, hospital_id)
    if not deleted:
        return (
            jsonify({"error": "Bed not found, or it's currently occupied -- release it first."}),
            400,
        )
    log_audit_event("delete", "bed_master", str(bed_id))
    return jsonify({"success": True})


@beds_bp.post("/api/beds/<int:bed_id>/assign")
@require_permissions("beds.write")
def beds_assign(bed_id):
    hospital_id = current_hospital_id()
    payload = request.get_json(silent=True) or {}
    error = validate_required_fields(payload, ["patient_id"])
    if error:
        return error

    patient_id = payload["patient_id"]
    existing = find_active_bed_for_patient(patient_id, hospital_id)
    if existing:
        if existing["id"] == bed_id:
            return jsonify({"success": True, "message": "Patient is already assigned to this bed.", "bed_id": bed_id}), 200
        return (
            jsonify(
                {
                    "error": (
                        f"This patient is already assigned to {existing['ward']} / "
                        f"Room {existing['room_no']} / Bed {existing['bed_no']}. "
                        "Release that bed first or transfer them."
                    )
                }
            ),
            409,
        )

    expected_los_days = payload.get("expected_los_days")
    try:
        expected_los_days = int(expected_los_days) if expected_los_days else None
    except (TypeError, ValueError):
        return jsonify({"error": "expected_los_days must be a number"}), 400

    try:
        result = assign_patient_to_bed(
            hospital_id,
            bed_id,
            patient_id,
            (payload.get("notes") or "").strip(),
            expected_los_days=expected_los_days,
        )
        from utils.database import link_bed_allocation_to_visit
        link_bed_allocation_to_visit(
            hospital_id,
            bed_id,
            appointment_id=payload.get("appointment_id"),
            encounter_id=payload.get("encounter_id"),
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 409
    except Exception as exc:
        if _is_unique_violation(exc):
            return jsonify({"error": "This bed or patient was just assigned by another user. Refresh and try again."}), 409
        if "foreign key" in str(exc).lower():
            # Was an unhandled 500: the patient id is not a registered patient.
            return jsonify({"error": "This patient has no confirmed patient record yet. Register or merge the patient first, then assign the bed."}), 404
        raise
    if result is None:
        return jsonify({"error": "Bed not found"}), 404

    try:
        link_er_requests_to_assignment(hospital_id, patient_id, bed_id, result["admission_id"])
    except Exception:  # never fail the assignment because the ER back-link could not be written
        logging.getLogger(__name__).exception("could not link ER request to bed assignment")

    log_audit_event(
        "assign", "bed_allocations", str(result["allocation_id"]),
        {"bed_id": bed_id, "patient_id": patient_id, "admission_id": result["admission_id"]},
    )
    return jsonify(result), 201


@beds_bp.post("/api/beds/<int:bed_id>/transfer")
@require_permissions("beds.write")
def beds_transfer(bed_id):
    """Moves the current occupant of bed_id to another available bed (e.g.
    ward -> ICU or a plain room change) while preserving the same admission --
    the point of this endpoint vs. release-then-assign is that it keeps one
    continuous admission/bed history instead of creating a disconnected new
    stay."""
    hospital_id = current_hospital_id()
    payload = request.get_json(silent=True) or {}
    error = validate_required_fields(payload, ["to_bed_id"])
    if error:
        return error

    try:
        to_bed_id = int(payload["to_bed_id"])
    except (TypeError, ValueError):
        return jsonify({"error": "to_bed_id must be a number"}), 400

    try:
        result = transfer_bed(
            hospital_id, bed_id, to_bed_id, (payload.get("reason") or "").strip() or None
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 409
    except Exception as exc:
        if _is_unique_violation(exc):
            return jsonify({"error": "The destination bed was just taken by another user. Refresh and try again."}), 409
        raise

    log_audit_event(
        "transfer", "bed_allocations", str(result["allocation_id"]),
        {"from_bed_id": bed_id, "to_bed_id": to_bed_id, "admission_id": result["admission_id"]},
    )
    return jsonify(result), 201


@beds_bp.get("/api/beds/<int:bed_id>/discharge-checklist")
@require_permissions("beds.read")
def beds_discharge_checklist(bed_id):
    """Read-only preview of pending dues/prescriptions for the patient
    currently in this bed -- shown before discharge. Never blocks discharge
    on its own (the /release endpoint still succeeds even if this reports
    pending items); it's informational so staff can make the call, matching
    real-world discharge-against-medical-advice cases."""
    hospital_id = current_hospital_id()
    checklist = get_discharge_checklist(hospital_id, bed_id)
    if checklist is None:
        return jsonify({"error": "This bed doesn't have an active patient assigned."}), 400
    return jsonify(checklist)


@beds_bp.post("/api/beds/<int:bed_id>/release")
@require_permissions("beds.write")
def beds_release(bed_id):
    hospital_id = current_hospital_id()
    payload = request.get_json(silent=True) or {}
    discharge_override_reason = (payload.get("discharge_override_reason") or "").strip() or None

    if not discharge_override_reason:
        checklist = get_discharge_checklist(hospital_id, bed_id)
        if checklist and float(checklist.get("total_due") or checklist.get("pending_amount") or 0) > 0.005:
            return jsonify({
                "error": "billing_due",
                "message": "Outstanding inpatient billing dues must be settled or a discharge_override_reason provided.",
                "checklist": checklist,
            }), 409

    room_charge_total = payload.get("room_charge_total")
    try:
        room_charge_total = float(room_charge_total) if room_charge_total not in (None, "") else None
    except (TypeError, ValueError):
        return jsonify({"error": "room_charge_total must be a number"}), 400

    released = release_bed(
        hospital_id,
        bed_id,
        discharge_override_reason=discharge_override_reason,
        room_charge_total=room_charge_total,
        created_by=g.current_user.get("username"),
    )
    if not released:
        return jsonify({"error": "This bed doesn't have an active patient assigned."}), 400
    log_audit_event("release", "bed_allocations", str(bed_id))
    # Patient 360: a finalized discharge becomes a follow-up enrollment (idempotent on the discharge event). This is a
    # side effect of the discharge, never a condition of it -- any failure is logged and the discharge stands.
    try:
        from modules.patient360.service import enroll_from_discharge

        enroll_from_discharge(hospital_id, bed_id=bed_id, actor=g.current_user.get("username"))
    except Exception:
        logging.getLogger(__name__).exception("patient360 enrollment after discharge failed (bed %s)", bed_id)
    return jsonify({"success": True})


@beds_bp.get("/api/beds/discharged")
@require_permissions("beds.read")
def beds_discharged():
    hospital_id = current_hospital_id()
    rows = list_discharged_patients(hospital_id)
    discharged_patients = []
    for r in rows:
        row = dict(r)
        name = f"{row.get('name') or ''} {row.get('last_name') or ''}".strip()
        discharged_patients.append(
            {
                "id": f"DISC-{row['allocation_id']}",
                "patientId": row["patient_id"],
                "patientName": name or row["patient_id"],
                "mrn": row["patient_id"],
                "ward": row["ward"],
                "roomNo": row["room_no"],
                "bedNo": row["bed_no"],
                "admissionDate": row["admission_date"].isoformat() if row.get("admission_date") else None,
                "dischargeDate": row["discharge_date"].isoformat() if row.get("discharge_date") else None,
                "lengthOfStayDays": row.get("length_of_stay_days") or 1,
                "dischargeReason": row.get("discharge_override_reason") or "Routine Discharge",
                "roomChargesTotal": float(row.get("room_charges_total") or 0),
                "attendingDoctor": row.get("attending_doctor") or "—",
            }
        )
    return jsonify({"discharged_patients": discharged_patients})
