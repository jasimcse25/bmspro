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
    local_ai_api_key: str = ""

    # --- AI gateway routing (Phase 3, AI_PROVIDER_ARCHITECTURE §5) ---
    # Default provider question CLOSED — Gemini, decided by Md
    # 2026-12-09 (FINAL_ARCHITECTURE §18 Q3). No key is configured by
    # default, so with no GOOGLE_API_KEY the gateway still honestly
    # reports Gemini `not_configured` and refuses AI work.
    # Model + fallback list still open: AI_DEFAULT_MODEL is empty, so
    # an unset model falls back to the Gemini adapter's built-in
    # default model (`gemini-3.5-flash-lite`, see
    # app/ai/providers/gemini.py); do NOT hardcode a model version
    # here. Phase 5 (2026-12-09): the built-in default changed from
    # `gemini-2.0-flash` — verified 404 "no longer available" for this
    # new AI Studio project, as is `gemini-2.5-flash` ("no longer
    # available to new users"); Google's recommendation for new users
    # is `gemini-3.5-flash-lite`, verified live (generateContent 200).
    # Fallback list stays empty (no approved fallback yet).
    # Per-task overrides win over the default; an explicit per-request
    # provider/model preference wins over both (routing may still
    # override it for task requirements / allowlist / health).
    ai_default_provider: str = "gemini"
    ai_default_model: str = ""
    ai_analyse_provider: str = ""
    ai_analyse_model: str = ""
    ai_structured_provider: str = ""
    ai_structured_model: str = ""
    ai_review_provider: str = ""
    ai_review_model: str = ""
    ai_explain_provider: str = ""
    ai_explain_model: str = ""
    # Approved fallback providers, comma-separated provider names
    # (e.g. "anthropic,gemini"). Empty = no fallback is approved.
    ai_fallback_providers: str = ""
    # Per-organisation monthly AI call quota (usage rows per org per
    # calendar month). Exceeding it returns 403 entitlement_required.
    ai_monthly_call_quota_per_org: int = 1000
    # Gateway timeouts / retry (AI_PROVIDER_ARCHITECTURE §9).
    ai_gateway_timeout_seconds: int = 60
    ai_document_timeout_seconds: int = 180
    ai_health_timeout_seconds: int = 10
    ai_max_attempts: int = 3  # total attempts per provider call, incl. the first
    ai_retry_base_seconds: float = 1.0  # exponential back-off base + jitter
    ai_health_check_interval_seconds: int = 300  # 5 minutes
    ai_health_consecutive_successes_required: int = 2  # debounce flapping (§12)
    ai_allow_repair_attempt: bool = True  # one re-prompt on structured-validation failure
    # Optional JSON override of the built-in price table
    # (app/ai/pricing.py); estimates only, never invoices.
    ai_price_table_json: str = ""

    ai_http_proxy: str = ""
    ai_https_proxy: str = ""
    # Phase 6 (2026-12-09): explicit egress-proxy config for the AI
    # gateway (AI_PROVIDER_ARCHITECTURE §6.1). Empty (default) preserves
    # the trust_env=False direct behaviour exactly: no ambient proxy env
    # is read. When set, the value is passed as httpx `proxy=` when the
    # provider clients are built (app/ai/providers/_http.py). Only one
    # value is used per client: AI_HTTPS_PROXY wins when both are set
    # (all provider APIs are HTTPS), else AI_HTTP_PROXY. Never put
    # credentials in these values in a committed file; they are env-only.

    # --- Billing (Phase 6) ---
    # Pluggable billing provider; "stub" is the only implementation
    # (test-mode/sandbox semantics, no live provider, no card data).
    # Md has not chosen a live billing provider.
    billing_provider: str = "stub"
    # Celery eager mode: when True, tasks run synchronously in-process
    # (tests / single-process dev). Default False: tasks are dispatched
    # to Redis and run on a worker; if the broker is unreachable the
    # report/trend endpoints fall back to in-process generation.
    celery_task_always_eager: bool = False

    cors_origins: list[str] = ["http://localhost:3000", "http://127.0.0.1:3000"]


@lru_cache
def get_settings() -> Settings:
    return Settings()
