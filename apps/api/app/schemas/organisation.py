import re
from datetime import datetime

from pydantic import BaseModel, ConfigDict, model_validator


def _slugify(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", value.strip().lower()).strip("-") or "organisation"


class OrganisationCreate(BaseModel):
    name: str
    slug: str | None = None
    edition: str = "saas"

    @model_validator(mode="after")
    def _default_slug(self):
        if not self.slug:
            self.slug = _slugify(self.name)
        return self


class OrganisationUpdate(BaseModel):
    name: str | None = None
    slug: str | None = None
    edition: str | None = None


class OrganisationRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    slug: str
    edition: str
    created_at: datetime
    updated_at: datetime
