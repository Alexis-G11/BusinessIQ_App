from datetime import datetime, timedelta, timezone

from app.config import settings

# Default trial length; override with TRIAL_DAYS in the environment.
TRIAL_DAYS = settings.trial_days


def trial_expiry(started_at: datetime, days: int | None = None) -> datetime:
    """Calculate the trial end while preserving the input timezone form."""
    return started_at + timedelta(days=TRIAL_DAYS if days is None else days)


def has_feature_access(
    *,
    phone_verified: bool,
    subscription_status: str,
    trial_ends_at: datetime | None,
    now: datetime | None = None,
    billing_enabled: bool = True,
    require_phone_verification: bool = True,
) -> bool:
    """Return whether an organization can use business features.

    * Phone verification (when required) always comes first: it is the trial's
      anti-abuse control.
    * While billing is disabled (free early-access mode) every verified business
      has full access, whatever its trial dates say.
    * Once billing is enabled, access needs an active subscription or a trial that
      has not ended yet.

    Database timestamps are stored as naive UTC. The helper also accepts aware
    datetimes so callers and tests can supply either representation safely.
    """
    if require_phone_verification and not phone_verified:
        return False
    if not billing_enabled:
        return subscription_status not in {"canceled_by_admin", "suspended"}
    if subscription_status == "active":
        return True
    if subscription_status != "trialing" or trial_ends_at is None:
        return False

    current = now or datetime.now(timezone.utc)
    end = trial_ends_at
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    else:
        current = current.astimezone(timezone.utc)
    if end.tzinfo is None:
        end = end.replace(tzinfo=timezone.utc)
    else:
        end = end.astimezone(timezone.utc)

    return end > current


def access_summary(
    *,
    phone_verified: bool,
    subscription_status: str,
    trial_ends_at: datetime | None,
    now: datetime | None = None,
) -> dict:
    """What the app should show about access, using the live settings."""
    current = now or datetime.now(timezone.utc)
    has_access = has_feature_access(
        phone_verified=phone_verified,
        subscription_status=subscription_status,
        trial_ends_at=trial_ends_at,
        now=current,
        billing_enabled=settings.billing_enabled,
        require_phone_verification=settings.require_phone_verification,
    )
    days_remaining = None
    if trial_ends_at is not None:
        end = trial_ends_at if trial_ends_at.tzinfo else trial_ends_at.replace(tzinfo=timezone.utc)
        seconds = (end - current).total_seconds()
        days_remaining = max(0, int(-(-seconds // 86400)))
    return {
        "billing_enabled": settings.billing_enabled,
        "free_access": not settings.billing_enabled,
        "subscription_status": subscription_status,
        "trial_ends_at": trial_ends_at,
        "trial_days_remaining": days_remaining,
        "has_access": has_access,
        "phone_verification_required": settings.require_phone_verification and not phone_verified,
    }
