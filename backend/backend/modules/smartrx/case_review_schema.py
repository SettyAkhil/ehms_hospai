"""Typed shapes for the AI case review: what the model may return, and what the doctor's screen receives.

The model's JSON is untrusted text. Each item is validated on its own, so one malformed concern drops that concern and nothing else.
Lengths are clipped here rather than rejected: a long sentence is still a usable sentence.
"""
from typing import Annotated, Literal, Optional

from pydantic import BaseModel, BeforeValidator, ConfigDict, ValidationError

ASSESSMENTS = ("appropriate_within_scope", "conditionally_appropriate", "requires_review", "high_risk", "insufficient_evidence")
Assessment = Literal["appropriate_within_scope", "conditionally_appropriate", "requires_review", "high_risk", "insufficient_evidence"]
Severity = Literal["info", "watch", "important"]
AnswerType = Literal["yes_no", "number", "date", "text", "choice"]


def _text(limit):
    def clip(value):
        return " ".join(str(value if value is not None else "").split())[:limit]
    return BeforeValidator(clip)


def _strings(limit, each, maximum):
    def clip(value):
        if not isinstance(value, list):
            return []
        return [" ".join(str(v).split())[:each] for v in value if str(v or "").strip()][:maximum]
    return BeforeValidator(clip)


def _enum(allowed, default):
    def pick(value):
        v = str(value or "").strip().lower().replace(" ", "_").replace("-", "_")
        return v if v in allowed else default
    return BeforeValidator(pick)


def _flag(value):
    return value.strip().lower() == "true" if isinstance(value, str) else bool(value)


class _Row(BaseModel):
    model_config = ConfigDict(extra="ignore")


Ids = Annotated[list, BeforeValidator(lambda v: v if isinstance(v, list) else [])]


class ConcernOut(_Row):
    medicine: Annotated[Optional[str], _text(120)] = None
    severity: Annotated[Severity, _enum(("info", "watch", "important"), "info")] = "info"
    title: Annotated[str, _text(100)] = ""
    detail: Annotated[str, _text(300)] = ""
    evidence: Ids = []


class AlternativeOut(_Row):
    instead_of: Annotated[str, _text(120)] = ""
    option: Annotated[str, _text(120)]
    reason: Annotated[str, _text(250)] = ""
    evidence: Ids = []


class SymptomMatchOut(_Row):
    symptom: Annotated[str, _text(60)]
    note: Annotated[str, _text(200)] = ""
    evidence: Ids = []


class QuestionOut(_Row):
    text: Annotated[str, _text(160)]
    symptom: Annotated[str, _text(60)]
    why: Annotated[str, _text(120)] = ""
    answer_type: Annotated[AnswerType, _enum(("yes_no", "number", "date", "text", "choice"), "yes_no")] = "yes_no"
    choices: Annotated[list, _strings(10, 40, 6)] = []
    unit: Annotated[str, _text(20)] = ""
    evidence: Ids = []


class FactReviewOut(_Row):
    id: Annotated[str, _text(300)]
    applies: Annotated[bool, BeforeValidator(_flag)] = False
    why: Annotated[str, _text(160)] = ""


class MedicineReviewOut(_Row):
    medicine: Annotated[str, _text(120)]
    indication: Annotated[str, _text(160)] = ""
    purpose: Annotated[str, _text(200)] = ""
    benefit_for_patient: Annotated[str, _text(240)] = ""
    assessment: Annotated[Assessment, _enum(ASSESSMENTS, "insufficient_evidence")] = "insufficient_evidence"
    monitoring: Annotated[list, _strings(6, 120, 5)] = []
    evidence: Ids = []


class PositiveOut(_Row):
    medicine: Annotated[str, _text(120)]
    observation: Annotated[str, _text(240)]
    benefit: Annotated[str, _text(240)] = ""
    evidence: Ids = []


class ConditionReviewOut(_Row):
    condition: Annotated[str, _text(100)]
    current_situation: Annotated[str, _text(300)] = ""
    progression: Annotated[str, _text(300)] = ""
    possible_complications: Annotated[list, _strings(6, 100, 5)] = []
    monitoring: Annotated[list, _strings(6, 120, 5)] = []
    evidence: Ids = []


class InvestigationOut(_Row):
    test: Annotated[str, _text(100)]
    reason: Annotated[str, _text(200)] = ""


def items(model, rows, limit):
    """The valid items of a list from the model; a malformed one is skipped on its own."""
    out = []
    for row in (rows if isinstance(rows, list) else [])[:limit]:
        if not isinstance(row, dict):
            continue
        try:
            out.append(model.model_validate(row))
        except ValidationError:
            continue
    return out
