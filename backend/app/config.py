from functools import lru_cache
from typing import List, Optional

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", case_sensitive=False)

    environment: str = "development"
    database_url: str = "postgresql+psycopg2://trustfarm:trustfarm@localhost:5432/trustfarm"
    migration_database_url: Optional[str] = None
    app_db_password: str = "trustfarm_app_dev_pass"
    db_pool_size: int = 10
    db_max_overflow: int = 20
    db_pool_timeout_seconds: int = 30
    db_pool_recycle_seconds: int = 1800
    ai_url: str = "http://localhost:8001"
    jwt_secret: str = "dev-secret-change-me"
    jwt_hours: int = 12
    access_token_minutes: int = 30
    refresh_token_days: int = 14
    admin_email: str = "admin@trustfarm.local"
    admin_password: str = "change-me-now"
    mqtt_host: str = "localhost"
    mqtt_port: int = 1883
    mqtt_user: str = "backend"
    mqtt_password: str = ""
    mqtt_enabled: bool = True
    mqtt_allow_legacy: bool = True
    mqtt_tls: bool = False
    mqtt_tls_ca: Optional[str] = None
    mqtt_admin_user: str = "admin"
    mqtt_admin_password: str = "trustfarm-dev-dynsec-admin-change-me"
    mqtt_backend_client_id: str = "trustfarm-backend"
    pump_w: float = 50
    soc_critical: float = 20
    soc_conserve: float = 40
    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173"
    enable_docs: bool = True
    secret_key_required_in_prod: bool = True
    device_max_clock_skew_seconds: int = 600
    device_max_future_seconds: int = 120
    telemetry_max_payload_bytes: int = 8192
    telemetry_rate_limit_per_minute: int = 120
    auth_rate_login_per_minute: int = 300
    auth_rate_password_reset_per_minute: int = 30
    auth_rate_invitations_per_minute: int = 120
    auth_rate_refresh_per_minute: int = 300
    auth_rate_mfa_per_minute: int = 60
    auth_rate_claim_per_minute: int = 120

    metrics_token: Optional[str] = Field(default=None, repr=False)
    # Assistant / Gemini Developer API. The key is only read server-side and is never returned.
    gemini_api_key: Optional[str] = Field(default=None, repr=False)
    gemini_model: str = ""
    assistant_enabled_default: bool = False
    assistant_daily_requests_per_user: int = 40
    assistant_daily_tokens_per_org: int = 200_000
    assistant_timeout_seconds: float = 45.0
    assistant_max_retries: int = 2
    assistant_max_output_tokens: int = 1200
    assistant_temperature: float = 0.2
    assistant_cost_in_per_million_cents: float = 0.0
    assistant_cost_out_per_million_cents: float = 0.0

    # Team communication. Uploaded media is stored on a private volume and only
    # served through authenticated, participant-checked downloads.
    tf_media_dir: str = "/var/lib/trustfarm/media"
    chat_upload_max_bytes: int = 10 * 1024 * 1024
    chat_message_max_chars: int = 4000
    call_max_participants: int = 4
    # Optional WebRTC ICE infrastructure. No public STUN/TURN is assumed; configure
    # these for reliable calls across NATs. Credentials are exposed to authenticated
    # clients only through /chat/ice-config (TURN credentials are client-side by design).
    webrtc_stun_urls: str = ""
    webrtc_turn_url: Optional[str] = None
    webrtc_turn_username: Optional[str] = None
    webrtc_turn_credential: Optional[str] = Field(default=None, repr=False)
    # Optional short-lived TURN REST credentials (coturn --use-auth-secret). When a
    # shared secret is set it takes precedence over static TURN username/credential.
    webrtc_turn_shared_secret: Optional[str] = Field(default=None, repr=False)
    webrtc_turn_ttl_seconds: int = 3600
    webrtc_turn_realm: str = "trustfarm"
    webrtc_turn_urls: str = ""
    webrtc_sfu_note: str = ""

    # Malware scanning of uploaded media. ClamAV daemon protocol (INSTREAM) is used.
    # When enabled, uploads are rejected if the scanner fails (fail closed by default)
    # and downloads of non-clean files are blocked. Unscanned files are never trusted.
    clamav_enabled: bool = False
    clamav_host: str = "clamav"
    clamav_port: int = 3310
    clamav_timeout_seconds: float = 20.0
    clamav_fail_closed: bool = True
    clamav_require_clean_download: bool = True
    # ClamAV signature database is mounted read-only from the clamavdata volume.
    # Readiness reports stale/missing signatures when CLAMAV_ENABLED is true.
    clamav_db_dir: str = "/var/lib/clamav"
    clamav_signature_max_age_hours: float = 72.0
    clamav_signature_check_enabled: bool = True
    quarantine_dir: str = "/var/lib/trustfarm/quarantine"
    quarantine_min_free_mb: int = 256
    quarantine_max_bytes: int = 2 * 1024 * 1024 * 1024
    media_min_free_mb: int = 128

    # Chat WebSocket resource limits (defence against abandoned/half-open sockets).
    ws_idle_timeout_seconds: float = 150.0
    ws_auth_recheck_seconds: float = 30.0
    ws_max_connections_per_user: int = 16

    # Push notification provider architecture. Providers stay disabled until their
    # server-side credentials are configured; queued deliveries record their state.
    push_worker_enabled: bool = True
    push_worker_interval_seconds: int = 5
    push_worker_max_staleness_seconds: int = 60
    push_max_attempts: int = 5
    push_retry_base_seconds: int = 30
    push_max_devices_per_user: int = 25
    vapid_public_key: str = ""
    vapid_private_key: Optional[str] = Field(default=None, repr=False)
    vapid_subject: str = "mailto:admin@example.com"
    fcm_project_id: Optional[str] = None
    fcm_service_account_file: Optional[str] = None
    fcm_service_account_json: Optional[str] = Field(default=None, repr=False)
    apns_key_id: Optional[str] = None
    apns_team_id: Optional[str] = None
    apns_bundle_id: Optional[str] = None
    apns_private_key_file: Optional[str] = None
    apns_private_key: Optional[str] = Field(default=None, repr=False)
    apns_use_sandbox: bool = False

    @property
    def cors_origin_list(self) -> List[str]:
        raw = self.cors_origins.strip()
        if raw == "*":
            return ["*"]
        return [o.strip() for o in raw.split(",") if o.strip()]

    @property
    def is_production(self) -> bool:
        return self.environment.lower() in ("production", "prod")

    def validate_runtime_secrets(self) -> None:
        if not self.is_production:
            return
        weak_jwt = {"", "dev-secret-change-me", "change-this-to-a-long-random-string", "secret"}
        weak_admin = {"", "change-me-now", "admin"}
        weak_db = {"", "trustfarm", "change-me"}
        if self.jwt_secret in weak_jwt or len(self.jwt_secret) < 32:
            raise RuntimeError("Production startup refused: JWT_SECRET is missing or weak")
        if self.admin_password in weak_admin or len(self.admin_password) < 12:
            raise RuntimeError("Production startup refused: ADMIN_PASSWORD is missing or weak")
        if self.admin_email.endswith(".local"):
            raise RuntimeError("Production startup refused: ADMIN_EMAIL must not use a .local address")
        if self.app_db_password in weak_db or self.app_db_password == "trustfarm_app_dev_pass":
            raise RuntimeError("Production startup refused: APP_DB_PASSWORD is missing or weak")
        if self.mqtt_admin_password in weak_db or self.mqtt_admin_password == "trustfarm-dev-dynsec-admin-change-me" or len(self.mqtt_admin_password) < 12:
            raise RuntimeError("Production startup refused: MQTT_DYNSEC_PASSWORD is missing or weak")
        if "trustfarm:trustfarm@" in self.database_url:
            raise RuntimeError("Production startup refused: DATABASE_URL uses default credentials")
        if "*" in self.cors_origin_list:
            raise RuntimeError("Production startup refused: CORS wildcard is forbidden")
        if self.enable_docs:
            raise RuntimeError("Production startup refused: ENABLE_DOCS must be false in production")
        if self.mqtt_enabled and self.mqtt_allow_legacy:
            raise RuntimeError("Production startup refused: MQTT_ALLOW_LEGACY must be false in production")


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
