"""BACnet and Modbus offline mappings (DATABASE_SCHEMA §§9.2–9.3, Phase 4).

OFFLINE tools only: import/export/validation of mapping files. **No
code in this module — or anywhere in the Phase 4 protocols work —
opens a live network connection to a device.** There are no
socket/bacpypes/pymodbus imports anywhere in this codebase; see
`tests/test_protocols.py::test_no_live_network_client_in_protocols`
which asserts that by scanning the module sources.

Partial unique indexes (deleted_at IS NULL) mirror migration 0006 and
are declared here so create_all-based tests enforce them too:
BACnet (project_id, device_instance, object_type, object_instance)
and Modbus (project_id, device_address, register_type,
register_address) — both only where all key columns are NOT NULL.
"""
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase

BACNET_OBJECT_TYPES = (
    "analog-input", "analog-output", "analog-value",
    "binary-input", "binary-output", "binary-value",
    "multi-state-input", "multi-state-output", "other",
)
MODBUS_REGISTER_TYPES = ("coil", "discrete_input", "holding_register", "input_register")
MODBUS_DATA_TYPES = ("uint16", "int16", "uint32", "int32", "float32", "bool")


class BacnetMapping(TimestampedBase):
    __tablename__ = "bacnet_mappings"
    __table_args__ = (
        Index("uq_bacnet_project_device_object", "project_id", "device_instance",
              "object_type", "object_instance", unique=True,
              sqlite_where=text("deleted_at IS NULL AND device_instance IS NOT NULL "
                                "AND object_type IS NOT NULL AND object_instance IS NOT NULL"),
              postgresql_where=text("deleted_at IS NULL AND device_instance IS NOT NULL "
                                    "AND object_type IS NOT NULL AND object_instance IS NOT NULL")),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    io_point_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("io_points.id", ondelete="SET NULL"), nullable=True, index=True
    )
    device_instance: Mapped[int | None] = mapped_column(Integer, nullable=True)
    object_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    object_instance: Mapped[int | None] = mapped_column(Integer, nullable=True)
    object_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    source_file_storage_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ModbusMapping(TimestampedBase):
    __tablename__ = "modbus_mappings"
    __table_args__ = (
        Index("uq_modbus_project_device_register", "project_id", "device_address",
              "register_type", "register_address", unique=True,
              sqlite_where=text("deleted_at IS NULL AND device_address IS NOT NULL "
                                "AND register_type IS NOT NULL AND register_address IS NOT NULL"),
              postgresql_where=text("deleted_at IS NULL AND device_address IS NOT NULL "
                                    "AND register_type IS NOT NULL AND register_address IS NOT NULL")),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    io_point_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("io_points.id", ondelete="SET NULL"), nullable=True, index=True
    )
    device_address: Mapped[int | None] = mapped_column(Integer, nullable=True)
    register_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    register_address: Mapped[int | None] = mapped_column(Integer, nullable=True)
    data_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    source_file_storage_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
