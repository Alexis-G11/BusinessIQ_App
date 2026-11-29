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
            org = Organization(name="Returning Shop", currency="usd", currency_exponent=2, timezone="UTC", subscription_status="trialing")
            db.add_all([old, org])
            await db.flush()
            db.add(OrganizationUser(organization_id=org.id, user_id=old.id, is_owner=True))
            await db.commit()

            new_id = uuid.uuid4()
            await _relink_user_id(db, old, new_id)
            await db.commit()

            user = await db.get(User, new_id)
            membership = await db.scalar(select(OrganizationUser).where(OrganizationUser.organization_id == org.id))
            assert user is not None and user.phone_number == phone
            assert membership.user_id == new_id
            assert await db.scalar(select(User).where(User.phone_number == phone)) is not None
        await engine.dispose()

    asyncio.run(run())
