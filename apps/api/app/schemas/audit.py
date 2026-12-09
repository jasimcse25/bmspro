from datetime import datetime

from pydantic import BaseModel, ConfigDict


class AuditRecordRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str | None = None
    user_id: str | None = None
    actor_type: str
    action: str
    resource_type: str
    resource_id: str | None = None
    details: dict = {}
    ip_address: str | None = None
    user_agent: str | None = None
    created_at: datetime
