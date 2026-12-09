"""Database persistence for registered medical/edge devices, readings log, and dead-letter queue."""
import hashlib
import json
import secrets
from datetime import datetime

from utils.database import get_connection, tables_exist


def hash_device_token(raw_token: str) -> str:
    return hashlib.sha256((raw_token or "").encode("utf-8")).hexdigest()


def generate_device_token() -> tuple[str, str, str]:
    """Return (raw_token, sha256_hash, prefix)."""
    raw = "dev_" + secrets.token_urlsafe(24)
    return raw, hash_device_token(raw), raw[:12]


def ensure_device_tables() -> None:
    """Create device registry, readings log, and dead-letter tables if absent."""
    with get_connection() as conn:
        if tables_exist(conn.cursor(), "registered_devices", "device_readings_log", "device_dead_letter"):
            return
    with get_connection(admin=True) as conn:
        cur = conn.cursor()
        if tables_exist(cur, "registered_devices", "device_readings_log", "device_dead_letter"):
            return
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS registered_devices (
                id SERIAL PRIMARY KEY,
                hospital_id INTEGER NOT NULL,
                device_name TEXT NOT NULL,
                device_type TEXT NOT NULL,
                protocol TEXT NOT NULL,
                endpoint_url TEXT,
                poll_interval_sec INTEGER NOT NULL DEFAULT 30,
                api_key_hash TEXT NOT NULL,
                api_key_prefix TEXT,
                ward_or_dept TEXT,
                mapped_bed_id TEXT,
                mapped_patient_id TEXT,
                enabled BOOLEAN NOT NULL DEFAULT TRUE,
                status TEXT NOT NULL DEFAULT 'online',
                last_seen_at TIMESTAMP,
                last_error TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS device_readings_log (
                id SERIAL PRIMARY KEY,
                hospital_id INTEGER NOT NULL,
                device_id INTEGER NOT NULL,
                external_reading_id TEXT NOT NULL,
                reading_type TEXT NOT NULL,
                patient_id TEXT,
                payload_hash TEXT NOT NULL,
                normalized_json TEXT NOT NULL,
                alerts_json TEXT,
                fetched_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (hospital_id, device_id, external_reading_id)
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS device_dead_letter (
                id SERIAL PRIMARY KEY,
                hospital_id INTEGER NOT NULL,
                device_id INTEGER,
                protocol TEXT,
                raw_payload TEXT,
                error_reason TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        cur.execute(
            "CREATE INDEX IF NOT EXISTS idx_registered_devices_hosp ON registered_devices (hospital_id)"
        )
        cur.execute(
            "CREATE INDEX IF NOT EXISTS idx_device_readings_hosp_time ON device_readings_log (hospital_id, fetched_at DESC)"
        )
        conn.commit()


def _serialize_device(row: dict) -> dict:
    d = dict(row)
    d.pop("api_key_hash", None)
    for k in ("last_seen_at", "created_at"):
        if isinstance(d.get(k), datetime):
            d[k] = d[k].isoformat()
    return d


def list_devices(hospital_id: str) -> list[dict]:
    ensure_device_tables()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            "SELECT * FROM registered_devices WHERE hospital_id = ? ORDER BY id DESC",
            (hospital_id,),
        )
        return [_serialize_device(r) for r in cur.fetchall()]


def get_device(device_id: int, hospital_id: str) -> dict | None:
    ensure_device_tables()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            "SELECT * FROM registered_devices WHERE id = ? AND hospital_id = ?",
            (device_id, hospital_id),
        )
        row = cur.fetchone()
        return _serialize_device(row) if row else None


def get_device_raw(device_id: int, hospital_id: str) -> dict | None:
    ensure_device_tables()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            "SELECT * FROM registered_devices WHERE id = ? AND hospital_id = ?",
            (device_id, hospital_id),
        )
        row = cur.fetchone()
        return dict(row) if row else None


def authenticate_device_token(raw_token: str) -> dict | None:
    if not raw_token:
        return None
    ensure_device_tables()
    token_hash = hash_device_token(raw_token.strip())
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT public.device_resolve_token(?)", (token_hash,))
        row = cur.fetchone()
        if not row:
            return None
        val = row[0] if not isinstance(row, dict) else next(iter(row.values()), None)
        if isinstance(val, str):
            val = json.loads(val)
        return dict(val) if val else None


def create_device(hospital_id: str, data: dict) -> tuple[dict, str]:
    ensure_device_tables()
    raw_token, key_hash, key_prefix = generate_device_token()
    poll_sec = max(5, min(int(data.get("poll_interval_sec") or 30), 86400))
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO registered_devices (
                hospital_id, device_name, device_type, protocol, endpoint_url,
                poll_interval_sec, api_key_hash, api_key_prefix, ward_or_dept,
                mapped_bed_id, mapped_patient_id, enabled, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'online')
            """,
            (
                hospital_id,
                data["device_name"].strip(),
                data["device_type"].strip(),
                data["protocol"].strip(),
                (data.get("endpoint_url") or "").strip() or None,
                poll_sec,
                key_hash,
                key_prefix,
                (data.get("ward_or_dept") or "").strip() or None,
                (data.get("mapped_bed_id") or "").strip() or None,
                (data.get("mapped_patient_id") or "").strip() or None,
                bool(data.get("enabled", True)),
            ),
        )
        device_id = cur.lastrowid
        conn.commit()
    return get_device(device_id, hospital_id), raw_token


def update_device(device_id: int, hospital_id: str, data: dict) -> dict | None:
    ensure_device_tables()
    allowed = (
        "device_name",
        "device_type",
        "protocol",
        "endpoint_url",
        "poll_interval_sec",
        "ward_or_dept",
        "mapped_bed_id",
        "mapped_patient_id",
        "enabled",
        "status",
    )
    sets = []
    params = []
    for field in allowed:
        if field in data:
            val = data[field]
            if field == "poll_interval_sec":
                val = max(5, min(int(val or 30), 86400))
            sets.append(f"{field} = ?")
            params.append(val)
    if not sets:
        return get_device(device_id, hospital_id)
    params.extend([device_id, hospital_id])
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            f"UPDATE registered_devices SET {', '.join(sets)} WHERE id = ? AND hospital_id = ?",
            tuple(params),
        )
        conn.commit()
    return get_device(device_id, hospital_id)


def delete_device(device_id: int, hospital_id: str) -> bool:
    ensure_device_tables()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            "DELETE FROM registered_devices WHERE id = ? AND hospital_id = ?",
            (device_id, hospital_id),
        )
        deleted = cur.rowcount > 0
        conn.commit()
        return deleted


def mark_device_health(device_id: int, status: str, last_error: str | None = None) -> None:
    ensure_device_tables()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            """
            UPDATE registered_devices
            SET status = ?, last_seen_at = CURRENT_TIMESTAMP, last_error = ?
            WHERE id = ?
            """,
            (status, last_error, device_id),
        )
        conn.commit()


def record_device_reading(
    *,
    hospital_id: str,
    device_id: int,
    external_reading_id: str,
    reading_type: str,
    patient_id: str | None,
    raw_payload: str,
    normalized: dict,
    alerts: list[dict],
) -> tuple[bool, int | None]:
    """Insert reading idempotently. Returns (inserted, row_id)."""
    ensure_device_tables()
    payload_hash = hashlib.sha256((raw_payload or "").encode("utf-8")).hexdigest()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO device_readings_log (
                hospital_id, device_id, external_reading_id, reading_type,
                patient_id, payload_hash, normalized_json, alerts_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (hospital_id, device_id, external_reading_id) DO NOTHING
            """,
            (
                hospital_id,
                device_id,
                external_reading_id,
                reading_type,
                patient_id,
                payload_hash,
                json.dumps(normalized),
                json.dumps(alerts),
            ),
        )
        inserted = cur.rowcount > 0
        row_id = cur.lastrowid if inserted else None
        conn.commit()
        return inserted, row_id


def record_dead_letter(
    *,
    hospital_id: str,
    device_id: int | None,
    protocol: str,
    raw_payload: str,
    error_reason: str,
) -> int:
    ensure_device_tables()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO device_dead_letter (hospital_id, device_id, protocol, raw_payload, error_reason)
            VALUES (?, ?, ?, ?, ?)
            """,
            (hospital_id, device_id, protocol, (raw_payload or "")[:8000], error_reason[:1000]),
        )
        row_id = cur.lastrowid
        conn.commit()
        return row_id


def list_device_readings(hospital_id: str, limit: int = 50) -> list[dict]:
    ensure_device_tables()
    lim = max(1, min(int(limit or 50), 200))
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT r.*, d.device_name, d.device_type, d.mapped_bed_id
            FROM device_readings_log r
            LEFT JOIN registered_devices d ON d.id = r.device_id
            WHERE r.hospital_id = ?
            ORDER BY r.id DESC
            LIMIT ?
            """,
            (hospital_id, lim),
        )
        out = []
        for row in cur.fetchall():
            item = dict(row)
            if isinstance(item.get("fetched_at"), datetime):
                item["fetched_at"] = item["fetched_at"].isoformat()
            try:
                item["normalized"] = json.loads(item.pop("normalized_json") or "{}")
            except Exception:
                item["normalized"] = {}
            try:
                item["alerts"] = json.loads(item.pop("alerts_json") or "[]")
            except Exception:
                item["alerts"] = []
            out.append(item)
        return out


def list_dead_letters(hospital_id: str, limit: int = 50) -> list[dict]:
    ensure_device_tables()
    lim = max(1, min(int(limit or 50), 200))
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT * FROM device_dead_letter
            WHERE hospital_id = ?
            ORDER BY id DESC
            LIMIT ?
            """,
            (hospital_id, lim),
        )
        out = []
        for row in cur.fetchall():
            item = dict(row)
            if isinstance(item.get("created_at"), datetime):
                item["created_at"] = item["created_at"].isoformat()
            out.append(item)
        return out


def list_pull_devices_due() -> list[dict]:
    ensure_device_tables()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT * FROM registered_devices
            WHERE enabled = TRUE
              AND protocol = 'rest_pull'
              AND endpoint_url IS NOT NULL
              AND endpoint_url != ''
            """
        )
        return [dict(r) for r in cur.fetchall()]
