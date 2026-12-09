from datetime import datetime

from pydantic import BaseModel, ConfigDict


class AuditActivityRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    action: str
    resource_type: str
    resource_id: str | None = None
    user_id: str | None = None
    created_at: datetime


class DashboardSummary(BaseModel):
    projects_count: int
    documents_count: int
    io_points_count: int
    buildings_count: int
    systems_count: int
    equipment_count: int
    controllers_count: int
    recent_activity: list[AuditActivityRead] = []
