import json

from flask import jsonify, request


def paginate_collection(rows, legacy_key: str, default_limit: int = 50, max_limit: int = 200):
    """Apply optional pagination (`limit`, `offset`/`page`) with a hard cap of `max_limit`.

    When no paging query params are supplied, preserves `{legacy_key: rows}` for one
    release so existing callers do not break, and attaches a deprecation header.
    When paging params are supplied, returns `{items, <legacy_key>, total, limit, offset}`.
    """
    has_paging = any(k in request.args for k in ("limit", "offset", "page"))
    if not has_paging:
        resp = jsonify({legacy_key: rows})
        resp.headers["X-Pagination-Deprecated"] = "Unbounded list response is deprecated; pass ?limit=50&offset=0"
        return resp
    raw_limit = request.args.get("limit", type=int)
    limit = default_limit if raw_limit is None else max(1, min(raw_limit, max_limit))
    raw_offset = request.args.get("offset", type=int)
    if raw_offset is not None:
        offset = max(0, raw_offset)
    else:
        page = max(1, request.args.get("page", default=1, type=int) or 1)
        offset = (page - 1) * limit
    page_rows = rows[offset : offset + limit]
    return jsonify({
        "items": page_rows,
        legacy_key: page_rows,
        "total": len(rows),
        "limit": limit,
        "offset": offset,
    })


def row_to_dict(row):
    if row is None:
        return None
    data = dict(row)
    data.pop("aadhar_hash", None)  # the identity key never leaves the server
    module_access = data.get("module_access")
    if isinstance(module_access, str):
        try:
            parsed = json.loads(module_access)
            if isinstance(parsed, list):
                data["module_access"] = parsed
        except json.JSONDecodeError:
            data["module_access"] = []
    return data


def rows_to_dicts(rows):
    return [row_to_dict(row) for row in rows]


def validate_required_fields(payload, fields):
    missing = [field for field in fields if payload.get(field) in (None, "")]
    if missing:
        return jsonify({"error": "Missing required fields", "missing": missing}), 400
    return None
