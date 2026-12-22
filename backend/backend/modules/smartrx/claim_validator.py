"""Stage 4: Claim-level citation validation and bounded JSON retry (max 1 retry)."""
from __future__ import annotations

import json
from typing import Any, Callable

STRICT_RETRY_SUFFIX = (
    "\n\nYour previous reply was not valid JSON. Return ONLY a single valid JSON object "
    "matching the exact schema, with no markdown fences and no surrounding prose."
)


def call_with_bounded_retry(
    call_fn: Callable[[str], str],
    prompt: str,
    *,
    max_retries: int = 1,
) -> tuple[dict[str, Any], int]:
    """Call the model, retrying at most `max_retries` (1) time with a stricter prompt on invalid JSON."""
    attempts = 0
    current_prompt = prompt
    last_err: Exception | None = None
    while attempts <= max_retries:
        raw = call_fn(current_prompt)
        attempts += 1
        try:
            parsed = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
            if not isinstance(parsed, dict):
                raise ValueError("Model did not return a JSON object")
            return parsed, attempts - 1
        except Exception as exc:
            last_err = exc
            current_prompt = prompt + STRICT_RETRY_SUFFIX
    raise ValueError(f"Model failed to return valid JSON after {attempts} attempt(s): {last_err}")


def validate_claims(
    claims: list[dict[str, Any]],
    evidence_by_id: dict[str, dict[str, Any]],
    verifier: Callable[[str, str], dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Validate each claim against its cited evidence text and source_version.

    Returns (supported_claims, rejected_claims).
    """
    supported: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []

    for claim in claims or []:
        text = str(claim.get("text") or claim.get("detail") or "").strip()
        cids = list(claim.get("evidence") or [])
        if not cids:
            rejected.append({**claim, "reject_reason": "missing_citation"})
            continue

        valid_citations: list[dict[str, str]] = []
        reason = None
        for cid in cids:
            ev = evidence_by_id.get(cid)
            if not ev:
                reason = f"unknown_citation:{cid}"
                continue
            ver = str(ev.get("source_version") or "").strip()
            if not ver:
                reason = f"missing_source_version:{cid}"
                continue
            passage = str(ev.get("passage_text") or ev.get("text") or "")
            if verifier is not None:
                verdict = verifier(text, passage)
                if not verdict.get("supported"):
                    reason = verdict.get("reason") or f"not_supported:{cid}"
                    continue
                quote = str(verdict.get("quote") or "").strip()
                if quote and quote.lower() not in passage.lower():
                    reason = f"invalid_verifier_quote:{cid}"
                    continue
            valid_citations.append({"id": cid, "source_version": ver})

        if valid_citations:
            supported.append({**claim, "verified_citations": valid_citations})
        else:
            rejected.append({**claim, "reject_reason": reason or "unsupported_claim"})

    return supported, rejected
