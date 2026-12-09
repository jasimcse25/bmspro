"""Pydantic models for AI structured output (AI_PROVIDER_ARCHITECTURE §8).

The gateway validates every provider structured response against these
models **before** storing or returning it. A validation failure fails
the session (after one repair attempt, if allowed) and no invalid data
is stored as if it were valid. These models are versioned with the
prompt templates in `app/ai/prompts.py`.
"""
from pydantic import BaseModel, ConfigDict, Field

REQUIREMENT_CATEGORIES = ("functional", "performance", "safety", "interface", "other")
FINDING_SEVERITIES = ("critical", "major", "minor", "observation")
FINDING_TYPES = ("gap", "conflict", "ambiguity", "suggestion")


class ExtractedRequirementItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=2000)
    source_page: int | None = Field(default=None, ge=1)
    source_section: str | None = Field(default=None, max_length=500)
    category: str | None = Field(default=None)
    confidence: float = Field(default=0.5, ge=0.0, le=1.0)

    def normalised_category(self) -> str:
        return self.category if self.category in REQUIREMENT_CATEGORIES else "other"


class RequirementExtractionResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    requirements: list[ExtractedRequirementItem] = Field(default_factory=list, max_length=500)


class ReviewFindingItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    requirement_reference: str | None = Field(default=None, max_length=64)
    severity: str = Field(default="observation")
    finding_type: str = Field(default="suggestion")
    message: str = Field(min_length=1, max_length=2000)
    suggestion: str | None = Field(default=None, max_length=2000)

    def normalised_severity(self) -> str:
        return self.severity if self.severity in FINDING_SEVERITIES else "observation"

    def normalised_finding_type(self) -> str:
        return self.finding_type if self.finding_type in FINDING_TYPES else "suggestion"


class RequirementsReviewResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    findings: list[ReviewFindingItem] = Field(default_factory=list, max_length=500)
