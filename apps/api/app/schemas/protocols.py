"""BACnet / Modbus mapping schemas (API_SPECIFICATION §21, Phase 4)."""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.protocols import (
    BACNET_OBJECT_TYPES,
    MODBUS_DATA_TYPES,
    MODBUS_REGISTER_TYPES,
)


class BacnetMappingCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    io_point_id: str | None = None
    device_instance: int | None = Field(default=None, ge=0)
    object_type: str | None = Field(default=None, pattern="|".join(BACNET_OBJECT_TYPES))
    object_instance: int | None = Field(default=None, ge=0)
    object_name: str | None = None


class BacnetMappingUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    io_point_id: str | None = None
    device_instance: int | None = Field(default=None, ge=0)
    object_type: str | None = Field(default=None, pattern="|".join(BACNET_OBJECT_TYPES))
    object_instance: int | None = Field(default=None, ge=0)
    object_name: str | None = None


class BacnetMappingRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    io_point_id: str | None = None
    device_instance: int | None = None
    object_type: str | None = None
    object_instance: int | None = None
    object_name: str | None = None
    source_file_storage_key: str | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class ModbusMappingCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    io_point_id: str | None = None
    device_address: int | None = Field(default=None, ge=0, le=247)
    register_type: str | None = Field(default=None, pattern="|".join(MODBUS_REGISTER_TYPES))
    register_address: int | None = Field(default=None, ge=0)
    data_type: str | None = Field(default=None, pattern="|".join(MODBUS_DATA_TYPES))


class ModbusMappingUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    io_point_id: str | None = None
    device_address: int | None = Field(default=None, ge=0, le=247)
    register_type: str | None = Field(default=None, pattern="|".join(MODBUS_REGISTER_TYPES))
    register_address: int | None = Field(default=None, ge=0)
    data_type: str | None = Field(default=None, pattern="|".join(MODBUS_DATA_TYPES))


class ModbusMappingRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    io_point_id: str | None = None
    device_address: int | None = None
    register_type: str | None = None
    register_address: int | None = None
    data_type: str | None = None
    source_file_storage_key: str | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class ValidateRowsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rows: list[dict] = Field(default_factory=list)


class ValidateRowsResponse(BaseModel):
    total_rows: int
    rows_with_issues: int
    issues: list[dict]


class ImportSummary(BaseModel):
    created: int
    skipped: int
    errors: list[dict]
