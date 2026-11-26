from datetime import UTC, datetime
from decimal import Decimal
from math import isfinite

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class WireModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, serialize_by_alias=True, validate_by_name=True
    )


def iso_milliseconds(value: datetime) -> str:
    """Use this only where the legacy contract interprets a naive timestamp as UTC."""
    aware = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return aware.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def json_number(value: Decimal) -> int | float:
    """For routes whose verified legacy contract uses a JavaScript number."""
    if not value.is_finite():
        raise ValueError("Expected a finite decimal")
    if value == value.to_integral_value():
        if abs(value) > 2**53 - 1:
            raise ValueError("Integer exceeds the safe JSON number range")
        return int(value)
    number = float(value)
    if not isfinite(number) or abs(number) > 2**53 - 1 or Decimal(str(number)) != value:
        raise ValueError("Decimal requires a route-specific wire representation")
    return number


class ErrorBody(WireModel):
    error: str
    code: str
    request_id: str
