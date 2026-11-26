from datetime import datetime
from enum import StrEnum

from sqlalchemy import ForeignKey, Index, Integer, MetaData, Text, text
from sqlalchemy.dialects.postgresql import ENUM, TIMESTAMP
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Tier(StrEnum):
    FREE = "FREE"
    PRO = "PRO"
    ENTERPRISE = "ENTERPRISE"
    NO_PLAN = "NO_PLAN"
    BASIC = "BASIC"
    MARKETPLACE = "MARKETPLACE"
    QUIZ = "QUIZ"


class CoachingFeeMode(StrEnum):
    CURRENT_DUE_BASED = "CURRENT_DUE_BASED"
    MONTH_COVERAGE = "MONTH_COVERAGE"


class Base(DeclarativeBase):
    metadata = MetaData(schema="public")


class Institute(Base):
    """Read projection of identity and policy fields. The catalog owns other columns."""

    __tablename__ = "Institute"
    __table_args__ = (Index("Institute_slug_key", "slug", unique=True),)

    id: Mapped[str] = mapped_column(Text, primary_key=True)
    name: Mapped[str] = mapped_column(Text)
    slug: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, server_default=text("'ACTIVE'::text"))
    plan: Mapped[Tier] = mapped_column(
        ENUM(Tier, name="Tier", schema="public", create_type=False),
        server_default=text("'MARKETPLACE'::\"Tier\""),
    )
    coaching_fee_mode: Mapped[CoachingFeeMode] = mapped_column(
        "coachingFeeMode",
        ENUM(CoachingFeeMode, name="CoachingFeeMode", schema="public", create_type=False),
        server_default=text("'CURRENT_DUE_BASED'::\"CoachingFeeMode\""),
    )
    timezone: Mapped[str] = mapped_column(Text, server_default=text("'Asia/Kolkata'::text"))
    created_at: Mapped[datetime] = mapped_column(
        "createdAt", TIMESTAMP(precision=3), server_default=text("CURRENT_TIMESTAMP")
    )
    updated_at: Mapped[datetime] = mapped_column("updatedAt", TIMESTAMP(precision=3))


class Admin(Base):
    __tablename__ = "Admin"
    __table_args__ = (Index("Admin_username_key", "username", unique=True),)

    id: Mapped[str] = mapped_column(Text, primary_key=True)
    username: Mapped[str] = mapped_column(Text)
    password: Mapped[str] = mapped_column(Text, deferred=True, deferred_raiseload=True)
    password_version: Mapped[int] = mapped_column(
        "passwordVersion", Integer, server_default=text("1")
    )
    role: Mapped[str] = mapped_column(Text, server_default=text("'INSTITUTE_ADMIN'::text"))
    institute_id: Mapped[str | None] = mapped_column(
        "instituteId",
        Text,
        ForeignKey(
            "public.Institute.id",
            name="Admin_instituteId_fkey",
            onupdate="CASCADE",
            ondelete="SET NULL",
        ),
    )


class AdminSession(Base):
    __tablename__ = "AdminSession"
    __table_args__ = (
        Index("AdminSession_adminId_revokedAt_expiresAt_idx", "adminId", "revokedAt", "expiresAt"),
    )

    id: Mapped[str] = mapped_column(Text, primary_key=True)
    admin_id: Mapped[str] = mapped_column(
        "adminId",
        Text,
        ForeignKey(
            "public.Admin.id",
            name="AdminSession_adminId_fkey",
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
    )
    device_label: Mapped[str | None] = mapped_column("deviceLabel", Text)
    ip_hash: Mapped[str | None] = mapped_column(
        "ipHash", Text, deferred=True, deferred_raiseload=True
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        "lastSeenAt", TIMESTAMP(precision=3), server_default=text("CURRENT_TIMESTAMP")
    )
    expires_at: Mapped[datetime] = mapped_column("expiresAt", TIMESTAMP(precision=3))
    revoked_at: Mapped[datetime | None] = mapped_column("revokedAt", TIMESTAMP(precision=3))
    created_at: Mapped[datetime] = mapped_column(
        "createdAt", TIMESTAMP(precision=3), server_default=text("CURRENT_TIMESTAMP")
    )


class RefreshToken(Base):
    __tablename__ = "RefreshToken"
    __table_args__ = (
        Index("RefreshToken_token_key", "token", unique=True),
        Index("RefreshToken_adminId_idx", "adminId"),
        Index("RefreshToken_sessionId_idx", "sessionId"),
        Index("RefreshToken_expiresAt_idx", "expiresAt"),
    )

    id: Mapped[str] = mapped_column(Text, primary_key=True)
    token: Mapped[str] = mapped_column(Text, deferred=True, deferred_raiseload=True)
    admin_id: Mapped[str] = mapped_column(
        "adminId",
        Text,
        ForeignKey(
            "public.Admin.id",
            name="RefreshToken_adminId_fkey",
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
    )
    session_id: Mapped[str | None] = mapped_column(
        "sessionId",
        Text,
        ForeignKey(
            "public.AdminSession.id",
            name="RefreshToken_sessionId_fkey",
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
    )
    expires_at: Mapped[datetime] = mapped_column("expiresAt", TIMESTAMP(precision=3))
    created_at: Mapped[datetime] = mapped_column(
        "createdAt", TIMESTAMP(precision=3), server_default=text("CURRENT_TIMESTAMP")
    )
