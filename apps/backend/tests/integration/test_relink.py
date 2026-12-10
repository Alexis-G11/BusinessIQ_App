"""Re-signing up with an email whose old login was deleted keeps the user's businesses.

    INTEGRATION_DATABASE=1 python -m pytest tests/integration -q
"""
import asyncio
import os
import uuid
from datetime import datetime, timezone

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)


def test_relink_keeps_phone_and_memberships():
    async def run():
        from sqlalchemy import select
        from app.database import AsyncSessionLocal, engine
        from app.models.organization import Organization
        from app.models.user import OrganizationUser, User
        from app.routers.auth import _relink_user_id

        async with AsyncSessionLocal() as db:
            phone = f"+1415{uuid.uuid4().int % 10**7:07d}"
            old = User(id=uuid.uuid4(), full_name="Returning Owner", email=f"back{uuid.uuid4().hex[:8]}@example.com",
                       phone_number=phone, phone_verified_at=datetime.now(timezone.utc).replace(tzinfo=None))
            org = Organization(plan="full", name="Returning Shop", currency="usd", currency_exponent=2, timezone="UTC", subscription_status="trialing")
            db.add_all([old, org])
            await db.flush()
            db.add(OrganizationUser(organization_id=org.id, user_id=old.id, is_owner=True))
            # Locked audit history written by the old login (cannot be updated)
            from app.services.audit import record_audit_event
            record_audit_event(db, organization_id=org.id, actor_user_id=old.id, action="organization.created",
                               target_type="organization", target_id=org.id, details={})
            await db.commit()
            old_id = old.id

            new_id = uuid.uuid4()
            await _relink_user_id(db, old, new_id)
            await db.commit()

            user = await db.get(User, new_id)
            membership = await db.scalar(select(OrganizationUser).where(OrganizationUser.organization_id == org.id))
            assert user is not None and user.phone_number == phone
            assert membership.user_id == new_id
            assert await db.scalar(select(User).where(User.phone_number == phone)) is not None
            # The old record stays as an archive for the audit history, without the email or phone
            archived = await db.get(User, old_id)
            assert archived is not None and archived.phone_number is None and archived.email.endswith("@invalid.businessiq.local")
            from sqlalchemy import text as sql
            assert await db.scalar(sql("select count(*) from organization_audit_events where actor_user_id = :u"), {"u": old_id}) == 1
        await engine.dispose()

    asyncio.run(run())


def test_onboard_twice_carries_on():
    """Pressing Continue again on "Almost there" finishes setup instead of failing."""
    async def run():
        from types import SimpleNamespace
        from unittest import mock
        from app.auth import AuthPayload
        from app.database import AsyncSessionLocal, engine
        from app.models.role import Role
        from app.routers import auth as auth_router
        from app.schemas.auth import OnboardRequest

        async with AsyncSessionLocal() as db:
            if await db.scalar(__import__("sqlalchemy").select(Role).where(Role.name == "owner")) is None:
                db.add(Role(name="owner"))
                await db.commit()
            user_id = uuid.uuid4()
            email = f"twice{uuid.uuid4().hex[:8]}@example.com"
            fake = SimpleNamespace(user=SimpleNamespace(email=email, email_confirmed_at=datetime.now(timezone.utc)))
            payload = AuthPayload(user_id=user_id, email=email)
            body = OnboardRequest(full_name="Twice Owner", phone_number=f"+231{uuid.uuid4().int % 10**9:09d}")
            with mock.patch.object(auth_router.supabase_admin.auth.admin, "get_user_by_id", return_value=fake):
                first = await auth_router.onboard(body, payload, db)
                second = await auth_router.onboard(body, payload, db)
            assert first.needs_onboarding is False and second.needs_onboarding is False
        await engine.dispose()

    asyncio.run(run())
