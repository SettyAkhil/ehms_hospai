"""Stage 4 tests: full-context retrieval, claim validation, missing source_version, bounded retry."""
import pytest
from modules.smartrx import claim_validator as cv, retrieval


def test_build_context_query_uses_whole_patient_context():
    q = retrieval.build_context_query(
        diagnosis="Hypertension",
        conditions=["CKD"],
        symptoms=["headache"],
        medicines=["Diclofenac"],
        patient={"age": 72, "pregnant": False, "creatinine_mg_dl": 2.1, "liver_disease": "cirrhosis"},
    )
    for token in ("Hypertension", "CKD", "headache", "Diclofenac", "renal", "hepatic", "elderly"):
        assert token in q


def test_claim_validator_rejects_irrelevant_contradicted_and_missing_version():
    ev = {
        "e1": {"source_version": "2024-STW", "text": "Avoid NSAIDs in severe chronic kidney disease."},
        "e2": {"source_version": "", "text": "Unversioned source text."},
    }
    claims = [
        {"text": "Avoid NSAIDs in CKD.", "evidence": ["e1"]},
        {"text": "NSAIDs are safe in CKD.", "evidence": ["e1"]},
        {"text": "Missing version claim.", "evidence": ["e2"]},
        {"text": "Unknown citation claim.", "evidence": ["fake:99"]},
    ]

    def fake_verifier(claim_text, passage):
        if "safe in ckd" in claim_text.lower():
            return {"supported": False, "reason": "contradicted_by_passage"}
        return {"supported": True, "quote": "Avoid NSAIDs"}

    ok, bad = cv.validate_claims(claims, ev, verifier=fake_verifier)
    assert len(ok) == 1 and ok[0]["verified_citations"] == [{"id": "e1", "source_version": "2024-STW"}]
    reasons = [b["reject_reason"] for b in bad]
    assert "contradicted_by_passage" in reasons
    assert any("missing_source_version" in r for r in reasons)
    assert any("unknown_citation" in r for r in reasons)


def test_bounded_retry_limits_to_one_retry():
    calls = []

    def flaky(prompt):
        calls.append(prompt)
        return "not json" if len(calls) == 1 else '{"ok": true}'

    out, retries = cv.call_with_bounded_retry(flaky, "base", max_retries=1)
    assert out == {"ok": True} and retries == 1
    assert len(calls) == 2
    assert "valid JSON" in calls[1]

    always_bad = []

    def broken(prompt):
        always_bad.append(prompt)
        return "still not json"

    with pytest.raises(ValueError):
        cv.call_with_bounded_retry(broken, "base", max_retries=1)
    assert len(always_bad) == 2  # initial + exactly 1 retry
