import os
import stat
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import Field, SecretStr, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DATABASE = "mathlogs_m1"
READER = "mathlogs_m1_reader"
AUTH_WRITER = "mathlogs_m2_auth"


class ConfigurationError(RuntimeError):
    pass


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="MATHLOGS_", env_file=None, hide_input_in_errors=True
    )

    environment: Literal["local", "test", "staging", "production"]
    db_socket: Path = Field(repr=False)
    db_port: int = Field(ge=1024, le=65535)
    db_isolation_id: SecretStr
    pool_size: int = Field(default=3, ge=1, le=10)
    pool_overflow: int = Field(default=0, ge=0, le=5)
    pool_timeout_seconds: float = Field(default=1, gt=0, le=10)
    db_connect_seconds: int = Field(default=2, ge=1, le=10)
    statement_timeout_ms: int = Field(default=750, ge=50, le=10000)
    request_timeout_seconds: float = Field(default=3, gt=0, le=30)
    max_request_bytes: int = Field(default=16384, ge=1, le=65536)
    request_concurrency: int = Field(default=64, ge=4, le=256)
    log_level: Literal["INFO", "WARNING", "ERROR"] = "INFO"
    docs_enabled: bool = False
    cors_origins: tuple[str, ...] = ()
    staging_authorized: bool = False
    auth_enabled: bool = False
    learner_sessions_enabled: bool = False
    auth_signing_key: SecretStr | None = None
    fixture_otp_budget_key: SecretStr | None = None

    @field_validator("db_isolation_id")
    @classmethod
    def valid_marker(cls, value: SecretStr) -> SecretStr:
        marker = value.get_secret_value()
        try:
            if str(UUID(marker, version=None)) == marker:
                return value
        except ValueError:
            pass
        raise ValueError("Expected an isolated fixture identifier")

    @field_validator("cors_origins")
    @classmethod
    def exact_origins(cls, origins: tuple[str, ...]) -> tuple[str, ...]:
        for origin in origins:
            parsed = urlsplit(origin)
            loopback = parsed.hostname in {"localhost", "127.0.0.1", "::1"}
            if (
                not parsed.hostname
                or (parsed.scheme != "https" and not (loopback and parsed.scheme == "http"))
                or origin != f"{parsed.scheme}://{parsed.netloc}"
                or parsed.username is not None
                or parsed.password is not None
                or "*" in origin
                or parsed.port == 0
            ):
                raise ValueError("Expected an exact HTTP loopback or HTTPS origin")
        return origins

    @model_validator(mode="after")
    def isolated_only(self) -> "Settings":
        if self.environment == "production":
            raise ValueError("Production is disabled in M1")
        if self.environment == "staging" and (not self.staging_authorized or self.docs_enabled):
            raise ValueError("Staging requires explicit authorization and private documentation")
        if self.auth_enabled and (
            self.environment not in {"test", "local"}
            or self.auth_signing_key is None
            or len(self.auth_signing_key.get_secret_value().encode()) < 32
        ):
            raise ValueError("Auth requires a synthetic local fixture and a separate signing key")
        if self.fixture_otp_budget_key is not None:
            budget_key = self.fixture_otp_budget_key.get_secret_value()
            if (
                not self.auth_enabled
                or self.auth_signing_key is None
                or len(budget_key.encode()) < 32
                or budget_key == self.auth_signing_key.get_secret_value()
            ):
                raise ValueError("Fixture OTP throttling requires isolated auth and a separate key")
        verify_socket_directory(self.db_socket)
        return self


def verify_socket_directory(path: Path) -> None:
    # libpq environment/service profiles may supply a TCP address alongside a Unix host.
    if any(
        os.environ.get(key) for key in ("PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE", "PGPASSWORD")
    ):
        raise ValueError("libpq address and service overrides are disabled")
    try:
        info = path.stat()
        if (
            not path.is_absolute()
            or path.resolve() != path
            or not stat.S_ISDIR(info.st_mode)
            or info.st_uid != os.getuid()
            or stat.S_IMODE(info.st_mode) != 0o700
        ):
            raise ValueError
    except (OSError, ValueError):
        raise ValueError("Expected an owned, private, canonical Unix socket directory") from None


def load_settings() -> Settings:
    try:
        return Settings()  # type: ignore[call-arg]  # BaseSettings supplies these from the environment.
    except (ValidationError, ValueError):
        raise ConfigurationError("Invalid or missing isolated MathLogs backend settings") from None
