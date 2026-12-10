import os

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # --- App ---
    # development | staging | production. On a hosting platform (Render sets RENDER,
    # Cloud Run sets K_SERVICE) it is production unless ENVIRONMENT says otherwise, so a
    # forgotten setting can never expose the API explorer or debug logging to the public.
    environment: str = Field(
        default_factory=lambda: "production" if (os.environ.get("RENDER") or os.environ.get("K_SERVICE")) else "development"
    )
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173,http://localhost:8081,http://localhost:19006"

    # --- Database (Supabase Postgres) ---
    database_url: str  # runtime: postgresql+asyncpg://...
    direct_url: str    # migrations: postgresql://... (or +psycopg2)

    # --- Supabase ---
    supabase_url: str
    supabase_anon_key: str
    supabase_service_role_key: str
    supabase_jwt_secret: str | None = None  # only for projects using the legacy HS256 secret
    auth_email_redirect_url: str = "http://localhost:8081/auth/callback"

    # --- Access & billing ---
    # While BILLING_ENABLED is false every verified business has full free access
    # (early-access mode). Flip it to true once Stripe prices are live.
    billing_enabled: bool = False
    trial_days: int = 14
    # Phone (SMS) verification protects the free trial from abuse. Needs an SMS
    # provider configured in Supabase Auth; set to false until that is ready.
    require_phone_verification: bool = True
    app_url: str = "http://localhost:8081"

    # --- Stripe (only used when BILLING_ENABLED=true) ---
    stripe_secret_key: str | None = None
    stripe_price_id: str | None = None  # recurring price for the BusinessIQ plan
    stripe_platform_webhook_secret: str | None = None
    stripe_connect_webhook_secret: str | None = None  # only if you add Stripe Connect

    # --- AI assistant ---
    # Provider: "gemini", "anthropic", or "auto" (Gemini when GEMINI_API_KEY is set,
    # otherwise Anthropic when ANTHROPIC_API_KEY is set).
    ai_provider: str = "auto"
    anthropic_api_key: str | None = None
    anthropic_model: str = "claude-sonnet-5-5"
    gemini_api_key: str | None = None
    # "-latest" aliases follow Google's newest Flash models, so a retired model never
    # breaks the assistant. The lighter model is tried when the main one is rate-limited.
    gemini_model: str = "gemini-flash-latest"
    gemini_fallback_model: str = "gemini-flash-lite-latest"
    ai_daily_message_limit: int = 100  # per user per day

    # --- WhatsApp bookkeeping (Meta WhatsApp Cloud API) ---
    # Off until all four are set; the app shows "Coming soon" meanwhile.
    # Stock alert emails. Render's free plan blocks normal email ports, so mail goes over the web (HTTPS):
    # Brevo (free 300 a day, sender = any email you verify there) or Resend (needs your own domain).
    email_provider: str = "brevo"                 # brevo | resend
    email_api_key: str | None = None
    email_from: str | None = None                 # e.g. alerts@yourdomain.com, or the Gmail you verified in Brevo
    email_from_name: str = "BusinessIQ"
    cron_secret: str | None = None                # the daily alert run must send this (X-Cron-Secret)
    sms_provider: str | None = None               # africastalking | twilio (empty: no SMS)
    sms_api_key: str | None = None
    sms_username: str | None = None               # Africa's Talking username, or Twilio Account SID
    sms_from: str | None = None                   # optional sender ID / Twilio number
    app_url: str = "https://businessiqapp-frontend.vercel.app"

    @property
    def email_enabled(self) -> bool:
        return bool(self.email_api_key and self.email_from)

    whatsapp_token: str | None = None            # permanent access token (System User)
    whatsapp_phone_number_id: str | None = None  # the BusinessIQ number's ID in Meta
    whatsapp_verify_token: str | None = None     # any secret phrase, also typed into Meta's webhook form
    whatsapp_app_secret: str | None = None       # Meta app secret: proves a webhook call came from Meta
    whatsapp_business_number: str = ""           # shown to owners, e.g. +250 7xx xxx xxx
    whatsapp_graph_version: str = "v21.0"

    @property
    def whatsapp_enabled(self) -> bool:
        return all(
            (v or "").strip()
            for v in (self.whatsapp_token, self.whatsapp_phone_number_id, self.whatsapp_verify_token, self.whatsapp_app_secret)
        )

    # --- Platform owner ---
    # Comma-separated emails allowed to read, publish and export customer feedback.
    platform_admin_emails: str = ""

    # --- Abuse protection ---
    auth_rate_limit_per_minute: int = 10  # per IP on signup/resend/onboarding endpoints

    @field_validator("environment")
    @classmethod
    def _check_environment(cls, v: str) -> str:
        v = v.lower()
        if v not in {"development", "staging", "production"}:
            raise ValueError("environment must be development, staging or production")
        return v

    @property
    def ai_backend(self) -> str | None:
        """Which AI service the assistant uses, or None when none is configured."""
        choice = (self.ai_provider or "auto").lower()
        if choice == "gemini":
            return "gemini" if self.gemini_api_key else None
        if choice == "anthropic":
            return "anthropic" if self.anthropic_api_key else None
        if self.gemini_api_key:
            return "gemini"
        return "anthropic" if self.anthropic_api_key else None

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @property
    def platform_admin_list(self) -> set[str]:
        return {e.strip().lower() for e in self.platform_admin_emails.split(",") if e.strip()}

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


settings = Settings()