from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase


class Organisation(TimestampedBase):
    __tablename__ = "organisations"

    name: Mapped[str] = mapped_column(String(255), nullable=False)
    slug: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    edition: Mapped[str] = mapped_column(String(32), default="saas", nullable=False)
    entitlements: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    ai_consent_external_providers: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    data_retention_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
