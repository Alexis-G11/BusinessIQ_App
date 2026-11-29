from datetime import datetime, timedelta, timezone

from app.subscriptions import TRIAL_DAYS, has_feature_access, trial_expiry


def test_trial_expiry_uses_configured_length():
    started_at = datetime(2026, 11, 7, 12, 30)
    assert trial_expiry(started_at) == started_at + timedelta(days=TRIAL_DAYS)
    assert trial_expiry(started_at, days=7) == datetime(2026, 11, 14, 12, 30)


def test_free_access_mode_ignores_expired_trial():
    now = datetime(2026, 11, 7, tzinfo=timezone.utc)
    assert has_feature_access(
        phone_verified=True,
        subscription_status="trialing",
        trial_ends_at=now - timedelta(days=30),
        now=now,
        billing_enabled=False,
    )


def test_free_access_mode_still_requires_phone_when_configured():
    assert not has_feature_access(
        phone_verified=False,
        subscription_status="trialing",
        trial_ends_at=None,
        billing_enabled=False,
    )


def test_phone_requirement_can_be_disabled():
    assert has_feature_access(
        phone_verified=False,
        subscription_status="pending_verification",
        trial_ends_at=None,
        billing_enabled=False,
        require_phone_verification=False,
    )


def test_suspended_business_has_no_access_even_when_free():
    assert not has_feature_access(
        phone_verified=True,
        subscription_status="suspended",
        trial_ends_at=None,
        billing_enabled=False,
    )


def test_phone_verification_is_required_even_for_active_subscription():
    assert not has_feature_access(
        phone_verified=False,
        subscription_status="active",
        trial_ends_at=None,
    )


def test_active_subscription_allows_verified_member():
    assert has_feature_access(
        phone_verified=True,
        subscription_status="active",
        trial_ends_at=None,
    )


def test_trial_is_accessible_until_its_end():
    now = datetime(2026, 11, 7, tzinfo=timezone.utc)
    assert has_feature_access(
        phone_verified=True,
        subscription_status="trialing",
        trial_ends_at=now + timedelta(seconds=1),
        now=now,
    )


def test_trial_expiry_is_exclusive():
    now = datetime(2026, 11, 7, tzinfo=timezone.utc)
    assert not has_feature_access(
        phone_verified=True,
        subscription_status="trialing",
        trial_ends_at=now,
        now=now,
    )


def test_inactive_status_does_not_grant_access_even_with_future_trial_end():
    now = datetime(2026, 11, 7, tzinfo=timezone.utc)
    assert not has_feature_access(
        phone_verified=True,
        subscription_status="past_due",
        trial_ends_at=now + timedelta(days=2),
        now=now,
    )
