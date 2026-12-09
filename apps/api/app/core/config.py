"""Application settings (pydantic-settings). No secrets are committed;
everything sensitive comes from the environment / .env (see .env.example)."""
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "BMS Engineering Pro AI"
    edition: str = "saas"  # saas | enterprise
    debug: bool = False

    # Primary database is PostgreSQL (docker-compose / DEPLOYMENT_ARCHITECTURE).
    # SQLite is only a documented fallback for local dev/tests without Postgres.
    database_url: str = "sqlite:///./bmspro.db"
    redis_url: str = "redis://localhost:6379/0"
    celery_broker_url: str = "redis://localhost:6379/0"

    secret_key: str = "change-me-in-production"

    # --- Auth (Phase 1, gate decision §18 Q1: in-house JWT) ---
    # AUTH_MODE is "jwt" (the only supported mode). The interim
    # X-Organisation-Id header was removed in Phase 1; there is no interim
    # mode any more.
    auth_mode: str = "jwt"
    access_token_expire_minutes: int = 15
    refresh_token_expire_days: int = 7
    password_min_length: int = 10
    jwt_algorithm: str = "HS256"

    # --- Rate limits (Phase 2, TENANT_SECURITY_DESIGN §5.3) ---
    # Login: 5 attempts/minute per IP and per account (email).
    # Register: 10 attempts/hour per IP. In-memory limiter (per-process
    # only); Redis-backed limiting is a Phase 6 item.
    login_rate_limit_per_minute: int = 5
    register_rate_limit_per_hour: int = 10

    # --- Document storage (Phase 2) ---
    # Local filesystem storage. The storage interface (app/core/storage.py)
    # is designed so an S3 implementation can replace it in Phase 6;
    # S3 is NOT live in Phase 2. Uploaded files are never committed:
    # `storage/` is in .gitignore.
    storage_path: str = "./storage"
    max_upload_mb: int = 25

    # AI providers — empty means "not configured"; the gateway reports that
    # honestly and never makes a real call without credentials.
    openai_api_key: str = ""
    anthropic_api_key: str = ""
    google_api_key: str = ""
    local_ai_base_url: str = ""

    cors_origins: list[str] = ["http://localhost:3000", "http://127.0.0.1:3000"]


@lru_cache
def get_settings() -> Settings:
    return Settings()
