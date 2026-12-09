"""Test cases + executions schemas (API_SPECIFICATION §19, Phase 4).

Execution create accepts `step_results` (JSON list of
`{step: int, result: pass|fail|skip|blocked, notes?}`) and the
execution record carries it (Phase 4 addition to §19.2). Executions
are immutable — there is no ExecutionUpdate schema on purpose.
"""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.testing import (
    SIGN_OFF_ROLES,
    STEP_RESULTS,
    TEST_CASE_STATUSES,
    TEST_EXECUTION_STATUSES,
    TEST_TYPES,
)


class StepResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    step: int = Field(ge=1)
    result: str = Field(pattern="|".join(STEP_RESULTS))
    notes: str | None = None


class TestCaseCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    test_type: str = Field(pattern="|".join(TEST_TYPES))
    reference: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1)
    description: str | None = None
    preconditions: str | None = None
    steps: list[dict] = Field(default_factory=list)
    expected_result: str | None = None
    requirement_ids: list[str] = Field(default_factory=list)
    io_point_ids: list[str] = Field(default_factory=list)


class TestCaseUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1)
    description: str | None = None
    preconditions: str | None = None
    steps: list[dict] | None = None
    expected_result: str | None = None
    status: str | None = Field(default=None, pattern="|".join(TEST_CASE_STATUSES))
    requirement_ids: list[str] | None = None
    io_point_ids: list[str] | None = None


class LatestExecutionSummary(BaseModel):
    id: str
    status: str
    executed_at: datetime | None = None
    executed_by: str | None = None


class TestCaseRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    test_type: str
    reference: str
    title: str
    description: str | None = None
    preconditions: str | None = None
    steps: list[dict] = Field(default_factory=list)
    expected_result: str | None = None
    status: str
    requirement_ids: list[str] = Field(default_factory=list)
    io_point_ids: list[str] = Field(default_factory=list)
    latest_execution: LatestExecutionSummary | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class ExecutionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str = Field(pattern="|".join(TEST_EXECUTION_STATUSES))
    result_notes: str | None = None
    step_results: list[StepResult] = Field(default_factory=list)
    executed_at: datetime | None = None


class ExecutionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    test_case_id: str
    executed_by: str | None = None
    status: str
    result_notes: str | None = None
    step_results: list[dict] = Field(default_factory=list)
    evidence_storage_key: str | None = None
    executed_at: datetime | None = None
    witnessed_by: str | None = None
    witnessed_at: datetime | None = None
    approved_by: str | None = None
    approved_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class SignOffRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str = Field(pattern="|".join(SIGN_OFF_ROLES))
