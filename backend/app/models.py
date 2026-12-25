"""SQLAlchemy ORM models matching migrations + legacy schema."""
from __future__ import annotations

from datetime import date, datetime
from typing import Optional

from sqlalchemy import (
    BigInteger, Boolean, Date, DateTime, Float, ForeignKey, Integer, Text, UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base

TZ = DateTime(timezone=True)


class Organization(Base):
    __tablename__ = "organizations"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(Text)
    slug: Mapped[str] = mapped_column(Text, unique=True)
    type: Mapped[str] = mapped_column(Text, default="customer")
    status: Mapped[str] = mapped_column(Text, default="active")
    timezone: Mapped[str] = mapped_column(Text, default="Asia/Colombo")
    country: Mapped[Optional[str]] = mapped_column(Text)
    assistant_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    settings: Mapped[dict] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    archived_at: Mapped[Optional[datetime]] = mapped_column(TZ)


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(Text, unique=True)
    name: Mapped[Optional[str]] = mapped_column(Text)
    password_hash: Mapped[str] = mapped_column(Text)
    role: Mapped[str] = mapped_column(Text, default="farmer")  # legacy compatibility role
    farm_id: Mapped[Optional[int]] = mapped_column(ForeignKey("farms.id"))
    status: Mapped[str] = mapped_column(Text, default="active")
    phone: Mapped[Optional[str]] = mapped_column(Text)
    locale: Mapped[str] = mapped_column(Text, default="en")
    last_login_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    token_version: Mapped[int] = mapped_column(Integer, default=0)
    mfa_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    mfa_secret: Mapped[Optional[str]] = mapped_column(Text)
    mfa_recovery_hashes: Mapped[list] = mapped_column(JSONB, default=list)
    mfa_last_used_step: Mapped[Optional[int]] = mapped_column(BigInteger)
    failed_logins: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class Membership(Base):
    __tablename__ = "memberships"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    role: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="active")
    invited_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    joined_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class SessionRecord(Base):
    __tablename__ = "sessions"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    refresh_token_hash: Mapped[str] = mapped_column(Text, unique=True)
    device_label: Mapped[Optional[str]] = mapped_column(Text)
    ip_hash: Mapped[Optional[str]] = mapped_column(Text)
    expires_at: Mapped[datetime] = mapped_column(TZ)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    last_used_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    mfa_level: Mapped[str] = mapped_column(Text, default="password")
    org_id: Mapped[Optional[int]] = mapped_column(ForeignKey("organizations.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class FarmAssignment(Base):
    __tablename__ = "farm_assignments"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    membership_id: Mapped[int] = mapped_column(ForeignKey("memberships.id"))
    farm_id: Mapped[int] = mapped_column(ForeignKey("farms.id"))
    role_override: Mapped[Optional[str]] = mapped_column(Text)
    starts_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    ends_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class ServiceGrant(Base):
    __tablename__ = "service_grants"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    farm_id: Mapped[Optional[int]] = mapped_column(ForeignKey("farms.id"))
    scope: Mapped[str] = mapped_column(Text, default="read")
    reason: Mapped[str] = mapped_column(Text)
    starts_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    ends_at: Mapped[datetime] = mapped_column(TZ)
    approved_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    work_order_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    revoked_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    status: Mapped[str] = mapped_column(Text, default="active")
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class Invitation(Base):
    __tablename__ = "invitations"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    email: Mapped[str] = mapped_column(Text)
    role: Mapped[str] = mapped_column(Text)
    farm_ids: Mapped[list] = mapped_column(JSONB, default=list)
    token_hash: Mapped[str] = mapped_column(Text, unique=True)
    expires_at: Mapped[datetime] = mapped_column(TZ)
    accepted_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class Farm(Base):
    __tablename__ = "farms"
    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    name: Mapped[str] = mapped_column(Text)
    location: Mapped[Optional[str]] = mapped_column(Text)
    crop: Mapped[Optional[str]] = mapped_column(Text)
    district: Mapped[Optional[str]] = mapped_column(Text)
    address: Mapped[Optional[str]] = mapped_column(Text)
    latitude: Mapped[Optional[float]] = mapped_column(Float)
    longitude: Mapped[Optional[float]] = mapped_column(Float)
    timezone: Mapped[str] = mapped_column(Text, default="Asia/Colombo")
    status: Mapped[str] = mapped_column(Text, default="active")
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class Zone(Base):
    __tablename__ = "zones"
    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    farm_id: Mapped[int] = mapped_column(ForeignKey("farms.id"))
    name: Mapped[str] = mapped_column(Text)
    area_ha: Mapped[Optional[float]] = mapped_column(Float)
    soil_type: Mapped[Optional[str]] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="active")
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class CropCycle(Base):
    __tablename__ = "crop_cycles"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    farm_id: Mapped[int] = mapped_column(ForeignKey("farms.id"))
    zone_id: Mapped[Optional[int]] = mapped_column(ForeignKey("zones.id"))
    crop_name: Mapped[str] = mapped_column(Text)
    variety: Mapped[Optional[str]] = mapped_column(Text)
    planting_date: Mapped[Optional[date]] = mapped_column(Date)
    expected_harvest: Mapped[Optional[date]] = mapped_column(Date)
    status: Mapped[str] = mapped_column(Text, default="active")
    notes: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class ZoneProfile(Base):
    __tablename__ = "zone_profiles"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    zone_id: Mapped[int] = mapped_column(ForeignKey("zones.id"))
    crop_cycle_id: Mapped[Optional[int]] = mapped_column(ForeignKey("crop_cycles.id"))
    soil_thresholds: Mapped[dict] = mapped_column(JSONB, default=dict)
    irrigation_rules: Mapped[dict] = mapped_column(JSONB, default=dict)
    sensor_calibration: Mapped[dict] = mapped_column(JSONB, default=dict)
    model_profile: Mapped[str] = mapped_column(Text, default="default-v1")
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class Reading(Base):
    __tablename__ = "readings"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    zone_id: Mapped[int] = mapped_column(ForeignKey("zones.id"))
    device_id: Mapped[Optional[int]] = mapped_column(ForeignKey("devices.id"))
    ts: Mapped[datetime] = mapped_column(TZ)
    received_at: Mapped[datetime] = mapped_column(TZ)
    device_ts: Mapped[Optional[datetime]] = mapped_column(TZ)
    sequence: Mapped[Optional[int]] = mapped_column(BigInteger)
    schema_version: Mapped[int] = mapped_column(Integer, default=1)
    dedupe_key: Mapped[Optional[str]] = mapped_column(Text)
    raw: Mapped[Optional[dict]] = mapped_column(JSONB)
    soil1: Mapped[Optional[float]] = mapped_column(Float)
    soil2: Mapped[Optional[float]] = mapped_column(Float)
    temp: Mapped[Optional[float]] = mapped_column(Float)
    hum: Mapped[Optional[float]] = mapped_column(Float)
    rain: Mapped[Optional[float]] = mapped_column(Float)
    flow: Mapped[Optional[float]] = mapped_column(Float)
    batt_v: Mapped[Optional[float]] = mapped_column(Float)
    batt_soc: Mapped[Optional[float]] = mapped_column(Float)
    gen_w: Mapped[Optional[float]] = mapped_column(Float)
    load_w: Mapped[Optional[float]] = mapped_column(Float)


class TrustResult(Base):
    __tablename__ = "trust_results"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    zone_id: Mapped[int] = mapped_column(ForeignKey("zones.id"))
    device_id: Mapped[Optional[int]] = mapped_column(ForeignKey("devices.id"))
    reading_id: Mapped[Optional[int]] = mapped_column(ForeignKey("readings.id"))
    ts: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    level: Mapped[str] = mapped_column(Text)
    score: Mapped[float] = mapped_column(Float)
    flags: Mapped[list] = mapped_column(JSONB, default=list)
    engine_version: Mapped[str] = mapped_column(Text, default="trust-v1")
    model_version: Mapped[Optional[str]] = mapped_column(Text)
    threshold_profile_version: Mapped[Optional[int]] = mapped_column(Integer)


class Recommendation(Base):
    __tablename__ = "recommendations"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    zone_id: Mapped[int] = mapped_column(ForeignKey("zones.id"))
    device_id: Mapped[Optional[int]] = mapped_column(ForeignKey("devices.id"))
    reading_id: Mapped[Optional[int]] = mapped_column(ForeignKey("readings.id"))
    ts: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    need: Mapped[Optional[str]] = mapped_column(Text)
    forecast_soil: Mapped[Optional[float]] = mapped_column(Float)
    irrigate: Mapped[bool] = mapped_column(Boolean, default=False)
    advice: Mapped[str] = mapped_column(Text)
    reason: Mapped[Optional[str]] = mapped_column(Text)
    model_version: Mapped[Optional[str]] = mapped_column(Text)


class EnergyRecord(Base):
    __tablename__ = "energy_records"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    zone_id: Mapped[int] = mapped_column(ForeignKey("zones.id"))
    ts: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    gen_w: Mapped[Optional[float]] = mapped_column(Float)
    load_w: Mapped[Optional[float]] = mapped_column(Float)
    batt_soc: Mapped[Optional[float]] = mapped_column(Float)
    mode: Mapped[str] = mapped_column(Text)
    irrigation_ok: Mapped[bool] = mapped_column(Boolean)
    message: Mapped[Optional[str]] = mapped_column(Text)


class Alert(Base):
    __tablename__ = "alerts"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    zone_id: Mapped[Optional[int]] = mapped_column(ForeignKey("zones.id"))
    device_id: Mapped[Optional[int]] = mapped_column(ForeignKey("devices.id"))
    ts: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    severity: Mapped[str] = mapped_column(Text)
    code: Mapped[str] = mapped_column(Text, default="ALERT")
    message: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="open")
    acknowledged: Mapped[bool] = mapped_column(Boolean, default=False)
    acknowledged_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    acknowledged_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    resolved_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    resolved_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    assigned_to: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    dedupe_key: Mapped[Optional[str]] = mapped_column(Text)
    last_seen_at: Mapped[Optional[datetime]] = mapped_column(TZ)


class Device(Base):
    __tablename__ = "devices"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[Optional[int]] = mapped_column(ForeignKey("organizations.id"))
    serial_uid: Mapped[str] = mapped_column(Text, unique=True)
    model: Mapped[str] = mapped_column(Text, default="esp32-trustfarm")
    hardware_revision: Mapped[Optional[str]] = mapped_column(Text)
    firmware_version: Mapped[Optional[str]] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="inventory")
    blocklisted_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    blocklist_reason: Mapped[Optional[str]] = mapped_column(Text)
    last_seen_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    warranty_start: Mapped[Optional[date]] = mapped_column(Date)
    warranty_end: Mapped[Optional[date]] = mapped_column(Date)
    calibration: Mapped[dict] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class DeviceCredential(Base):
    __tablename__ = "device_credentials"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[Optional[int]] = mapped_column(ForeignKey("organizations.id"))
    device_id: Mapped[int] = mapped_column(ForeignKey("devices.id"))
    credential_type: Mapped[str] = mapped_column(Text, default="password")
    secret_hash: Mapped[Optional[str]] = mapped_column(Text)
    fingerprint: Mapped[Optional[str]] = mapped_column(Text)
    mqtt_client_id: Mapped[str] = mapped_column(Text, unique=True)
    mqtt_username: Mapped[str] = mapped_column(Text, unique=True)
    status: Mapped[str] = mapped_column(Text, default="active")
    rotated_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    expires_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class DeviceAssignment(Base):
    __tablename__ = "device_assignments"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    device_id: Mapped[int] = mapped_column(ForeignKey("devices.id"))
    zone_id: Mapped[int] = mapped_column(ForeignKey("zones.id"))
    installed_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    removed_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    installed_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    removed_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    reason: Mapped[Optional[str]] = mapped_column(Text)


class ProvisioningToken(Base):
    __tablename__ = "provisioning_tokens"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    token_hash: Mapped[str] = mapped_column(Text, unique=True)
    device_id: Mapped[Optional[int]] = mapped_column(ForeignKey("devices.id"))
    farm_id: Mapped[Optional[int]] = mapped_column(ForeignKey("farms.id"))
    zone_id: Mapped[Optional[int]] = mapped_column(ForeignKey("zones.id"))
    work_order_id: Mapped[Optional[int]] = mapped_column(ForeignKey("work_orders.id"))
    expires_at: Mapped[datetime] = mapped_column(TZ)
    used_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    claimed_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class WorkOrder(Base):
    __tablename__ = "work_orders"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    farm_id: Mapped[int] = mapped_column(ForeignKey("farms.id"))
    type: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="open")
    assignee_user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    scheduled_for: Mapped[Optional[datetime]] = mapped_column(TZ)
    completed_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    notes: Mapped[Optional[str]] = mapped_column(Text)
    checklist: Mapped[list] = mapped_column(JSONB, default=list)
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class Task(Base):
    __tablename__ = "tasks"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    farm_id: Mapped[int] = mapped_column(ForeignKey("farms.id"))
    zone_id: Mapped[Optional[int]] = mapped_column(ForeignKey("zones.id"))
    title: Mapped[str] = mapped_column(Text)
    description: Mapped[Optional[str]] = mapped_column(Text)
    assignee_membership_id: Mapped[Optional[int]] = mapped_column(ForeignKey("memberships.id"))
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    due_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    priority: Mapped[str] = mapped_column(Text, default="normal")
    status: Mapped[str] = mapped_column(Text, default="open")
    completed_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class Conversation(Base):
    __tablename__ = "conversations"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    farm_id: Mapped[Optional[int]] = mapped_column(ForeignKey("farms.id"))
    type: Mapped[str] = mapped_column(Text, default="farm")
    name: Mapped[Optional[str]] = mapped_column(Text)
    description: Mapped[Optional[str]] = mapped_column(Text)
    avatar_color: Mapped[Optional[str]] = mapped_column(Text)
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    archived_at: Mapped[Optional[datetime]] = mapped_column(TZ)


class Message(Base):
    __tablename__ = "messages"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    conversation_id: Mapped[int] = mapped_column(ForeignKey("conversations.id"))
    sender_user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    body: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text, default="text")
    client_msg_id: Mapped[Optional[str]] = mapped_column(Text)
    forwarded_from_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    meta: Mapped[dict] = mapped_column(JSONB, default=dict)
    reply_to_id: Mapped[Optional[int]] = mapped_column(ForeignKey("messages.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    edited_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    deleted_at: Mapped[Optional[datetime]] = mapped_column(TZ)


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    type: Mapped[str] = mapped_column(Text)
    title: Mapped[str] = mapped_column(Text)
    body: Mapped[Optional[str]] = mapped_column(Text)
    resource_type: Mapped[Optional[str]] = mapped_column(Text)
    resource_id: Mapped[Optional[str]] = mapped_column(Text)
    severity: Mapped[str] = mapped_column(Text, default="info")
    read_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[Optional[int]] = mapped_column(ForeignKey("organizations.id"))
    actor_user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    actor_type: Mapped[str] = mapped_column(Text, default="user")
    action: Mapped[str] = mapped_column(Text)
    resource_type: Mapped[Optional[str]] = mapped_column(Text)
    resource_id: Mapped[Optional[str]] = mapped_column(Text)
    ip_hash: Mapped[Optional[str]] = mapped_column(Text)
    user_agent: Mapped[Optional[str]] = mapped_column(Text)
    metadata_json: Mapped[dict] = mapped_column("metadata", JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class AssistantThread(Base):
    __tablename__ = "assistant_threads"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    title: Mapped[str] = mapped_column(Text, default="Farm Assistant conversation")
    scope: Mapped[dict] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    archived_at: Mapped[Optional[datetime]] = mapped_column(TZ)


class AssistantMessage(Base):
    __tablename__ = "assistant_messages"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    thread_id: Mapped[int] = mapped_column(ForeignKey("assistant_threads.id"))
    role: Mapped[str] = mapped_column(Text)
    content: Mapped[str] = mapped_column(Text)
    citations: Mapped[list] = mapped_column(JSONB, default=list)
    provider_meta: Mapped[dict] = mapped_column(JSONB, default=dict)
    tokens_in: Mapped[int] = mapped_column(Integer, default=0)
    tokens_out: Mapped[int] = mapped_column(Integer, default=0)
    feedback: Mapped[Optional[str]] = mapped_column(Text)
    feedback_note: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class AssistantUsage(Base):
    __tablename__ = "assistant_usage"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    period: Mapped[date] = mapped_column(Date)
    requests: Mapped[int] = mapped_column(Integer, default=0)
    tokens_in: Mapped[int] = mapped_column(BigInteger, default=0)
    tokens_out: Mapped[int] = mapped_column(BigInteger, default=0)
    estimated_cost_cents: Mapped[float] = mapped_column(Float, default=0.0)
    limit_state: Mapped[str] = mapped_column(Text, default="ok")
    updated_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class ConversationParticipant(Base):
    __tablename__ = "conversation_participants"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    conversation_id: Mapped[int] = mapped_column(ForeignKey("conversations.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    role: Mapped[str] = mapped_column(Text, default="member")
    joined_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    left_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    last_read_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    last_read_message_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    last_delivered_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    muted: Mapped[bool] = mapped_column(Boolean, default=False)
    pinned_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    archived_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    updated_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class MessageReaction(Base):
    __tablename__ = "message_reactions"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    message_id: Mapped[int] = mapped_column(ForeignKey("messages.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    emoji: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class MessageStar(Base):
    __tablename__ = "message_stars"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    message_id: Mapped[int] = mapped_column(ForeignKey("messages.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class ConversationPin(Base):
    __tablename__ = "conversation_pins"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    conversation_id: Mapped[int] = mapped_column(ForeignKey("conversations.id"))
    message_id: Mapped[int] = mapped_column(ForeignKey("messages.id"))
    pinned_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class CallSession(Base):
    __tablename__ = "call_sessions"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    conversation_id: Mapped[int] = mapped_column(ForeignKey("conversations.id"))
    initiator_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    kind: Mapped[str] = mapped_column(Text, default="audio")
    status: Mapped[str] = mapped_column(Text, default="ringing")
    started_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    accepted_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    ended_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    ended_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    meta: Mapped[dict] = mapped_column(JSONB, default=dict)


class CallParticipant(Base):
    __tablename__ = "call_participants"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    call_id: Mapped[int] = mapped_column(ForeignKey("call_sessions.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    status: Mapped[str] = mapped_column(Text, default="invited")
    joined_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    left_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class TaskUpdate(Base):
    __tablename__ = "task_updates"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id"))
    author_user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class EquipmentItem(Base):
    __tablename__ = "equipment_items"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    farm_id: Mapped[Optional[int]] = mapped_column(ForeignKey("farms.id"))
    name: Mapped[str] = mapped_column(Text)
    category: Mapped[str] = mapped_column(Text, default="general")
    serial: Mapped[Optional[str]] = mapped_column(Text)
    quantity: Mapped[int] = mapped_column(Integer, default=1)
    status: Mapped[str] = mapped_column(Text, default="available")
    purchase_ref: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class Attachment(Base):
    __tablename__ = "attachments"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    uploader_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    storage_key: Mapped[str] = mapped_column(Text)
    filename: Mapped[str] = mapped_column(Text)
    mime: Mapped[str] = mapped_column(Text)
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    checksum: Mapped[Optional[str]] = mapped_column(Text)
    scan_status: Mapped[str] = mapped_column(Text, default="pending")
    scan_engine: Mapped[Optional[str]] = mapped_column(Text)
    scan_detail: Mapped[Optional[str]] = mapped_column(Text)
    scanned_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    quarantined_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    kind: Mapped[str] = mapped_column(Text, default="file")
    duration_ms: Mapped[Optional[int]] = mapped_column(Integer)
    message_id: Mapped[Optional[int]] = mapped_column(ForeignKey("messages.id"))
    task_update_id: Mapped[Optional[int]] = mapped_column(ForeignKey("task_updates.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class NotificationPreference(Base):
    __tablename__ = "notification_preferences"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    alert_severity_min: Mapped[str] = mapped_column(Text, default="warning")
    quiet_hours: Mapped[dict] = mapped_column(JSONB, default=dict)
    email_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    push_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    sms_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    categories: Mapped[dict] = mapped_column(JSONB, default=dict)
    timezone: Mapped[str] = mapped_column(Text, default="UTC")
    updated_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class Subscription(Base):
    __tablename__ = "subscriptions"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    plan_code: Mapped[str] = mapped_column(Text, default="pilot")
    status: Mapped[str] = mapped_column(Text, default="trial")
    started_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    ends_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    payment_status: Mapped[str] = mapped_column(Text, default="not_invoiced")
    entitlements: Mapped[dict] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class SupportTicket(Base):
    __tablename__ = "support_tickets"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    created_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    subject: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text)
    category: Mapped[str] = mapped_column(Text, default="general")
    priority: Mapped[str] = mapped_column(Text, default="P3")
    status: Mapped[str] = mapped_column(Text, default="open")
    assigned_to: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    first_response_due_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    resolution_due_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    first_responded_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    breached_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    pause_reason: Mapped[Optional[str]] = mapped_column(Text)
    complaint_flag: Mapped[bool] = mapped_column(Boolean, default=False)
    complaint_outcome: Mapped[Optional[str]] = mapped_column(Text)
    root_cause_code: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    resolved_at: Mapped[Optional[datetime]] = mapped_column(TZ)


class ExportJob(Base):
    __tablename__ = "export_jobs"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    requested_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    scope: Mapped[dict] = mapped_column(JSONB, default=dict)
    format: Mapped[str] = mapped_column(Text, default="csv")
    status: Mapped[str] = mapped_column(Text, default="pending")
    object_key: Mapped[Optional[str]] = mapped_column(Text)
    content: Mapped[Optional[str]] = mapped_column(Text)
    checksum: Mapped[Optional[str]] = mapped_column(Text)
    row_count: Mapped[int] = mapped_column(Integer, default=0)
    expires_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class WeatherSnapshot(Base):
    __tablename__ = "weather_snapshots"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    farm_id: Mapped[Optional[int]] = mapped_column(ForeignKey("farms.id"))
    ts: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    source: Mapped[str] = mapped_column(Text)
    payload: Mapped[dict] = mapped_column(JSONB, default=dict)


class OutboxEvent(Base):
    __tablename__ = "outbox_events"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[Optional[int]] = mapped_column(ForeignKey("organizations.id"))
    type: Mapped[str] = mapped_column(Text)
    payload: Mapped[dict] = mapped_column(JSONB, default=dict)
    status: Mapped[str] = mapped_column(Text, default="pending")
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    available_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    locked_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class PasswordResetToken(Base):
    __tablename__ = "password_reset_tokens"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    token_hash: Mapped[str] = mapped_column(Text, unique=True)
    expires_at: Mapped[datetime] = mapped_column(TZ)
    used_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class TelemetryDeadLetter(Base):
    __tablename__ = "telemetry_dead_letters"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[Optional[int]] = mapped_column(ForeignKey("organizations.id"))
    device_uid: Mapped[Optional[str]] = mapped_column(Text)
    topic: Mapped[Optional[str]] = mapped_column(Text)
    payload: Mapped[Optional[dict]] = mapped_column(JSONB)
    error: Mapped[str] = mapped_column(Text)
    received_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    replayed_at: Mapped[Optional[datetime]] = mapped_column(TZ)


class DeviceEvent(Base):
    __tablename__ = "device_events"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[Optional[int]] = mapped_column(ForeignKey("organizations.id"))
    device_id: Mapped[int] = mapped_column(ForeignKey("devices.id"))
    event_type: Mapped[str] = mapped_column(Text)
    severity: Mapped[str] = mapped_column(Text, default="info")
    payload: Mapped[dict] = mapped_column(JSONB, default=dict)
    received_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class HarvestRecord(Base):
    __tablename__ = "harvest_records"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    farm_id: Mapped[int] = mapped_column(ForeignKey("farms.id"))
    zone_id: Mapped[Optional[int]] = mapped_column(ForeignKey("zones.id"))
    crop_cycle_id: Mapped[Optional[int]] = mapped_column(ForeignKey("crop_cycles.id"))
    crop_name: Mapped[str] = mapped_column(Text)
    quantity_kg: Mapped[float] = mapped_column(Float)
    grade: Mapped[Optional[str]] = mapped_column(Text)
    harvested_at: Mapped[date] = mapped_column(Date, default=date.today)
    notes: Mapped[Optional[str]] = mapped_column(Text)
    recorded_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class ResourceLog(Base):
    __tablename__ = "resource_logs"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    farm_id: Mapped[int] = mapped_column(ForeignKey("farms.id"))
    zone_id: Mapped[Optional[int]] = mapped_column(ForeignKey("zones.id"))
    resource_type: Mapped[str] = mapped_column(Text)
    quantity: Mapped[float] = mapped_column(Float)
    unit: Mapped[str] = mapped_column(Text)
    product_name: Mapped[Optional[str]] = mapped_column(Text)
    applied_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    notes: Mapped[Optional[str]] = mapped_column(Text)
    recorded_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class NotificationDelivery(Base):
    __tablename__ = "notification_deliveries"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    notification_id: Mapped[int] = mapped_column(ForeignKey("notifications.id"))
    device_id: Mapped[Optional[int]] = mapped_column(ForeignKey("push_devices.id", ondelete="SET NULL"))
    channel: Mapped[str] = mapped_column(Text)
    provider: Mapped[Optional[str]] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="queued")
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    last_error: Mapped[Optional[str]] = mapped_column(Text)
    next_attempt_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    locked_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    sent_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class PushDevice(Base):
    __tablename__ = "push_devices"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    platform: Mapped[str] = mapped_column(Text)
    token: Mapped[str] = mapped_column(Text)
    token_hash: Mapped[str] = mapped_column(Text)
    p256dh: Mapped[Optional[str]] = mapped_column(Text)
    auth_secret: Mapped[Optional[str]] = mapped_column(Text)
    device_name: Mapped[Optional[str]] = mapped_column(Text)
    user_agent: Mapped[Optional[str]] = mapped_column(Text)
    locale: Mapped[Optional[str]] = mapped_column(Text)
    timezone: Mapped[Optional[str]] = mapped_column(Text)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    failure_count: Mapped[int] = mapped_column(Integer, default=0)
    last_seen_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    last_success_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    last_failure_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(TZ)
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)


class UploadQuarantine(Base):
    __tablename__ = "upload_quarantine"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"))
    uploader_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"))
    conversation_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    filename: Mapped[str] = mapped_column(Text)
    mime: Mapped[str] = mapped_column(Text)
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    checksum: Mapped[Optional[str]] = mapped_column(Text)
    storage_key: Mapped[str] = mapped_column(Text)
    signature: Mapped[Optional[str]] = mapped_column(Text)
    engine: Mapped[str] = mapped_column(Text, default="clamav")
    status: Mapped[str] = mapped_column(Text, default="quarantined")
    created_at: Mapped[datetime] = mapped_column(TZ, default=datetime.utcnow)
