"""Customer feedback: consent gates publishing, the public average counts every rating, JSON export.

    INTEGRATION_DATABASE=1 python -m pytest tests/integration -q
"""
import asyncio
import json
import os
import uuid

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("INTEGRATION_DATABASE") != "1",
    reason="set INTEGRATION_DATABASE=1 with a disposable migrated database",
)


def test_feedback_flow():
    async def run():
        from fastapi import HTTPException
        from sqlalchemy import delete
        from app.config import settings
        from app.database import AsyncSessionLocal, engine
        from app.models.feedback import PlatformFeedback
        from app.models.user import User
        from app.routers import feedback as fb

        async with AsyncSessionLocal() as db:
            await db.execute(delete(PlatformFeedback))
            owner = User(id=uuid.uuid4(), full_name="Owner", email=f"owner{uuid.uuid4().hex[:6]}@example.com")
            shop = User(id=uuid.uuid4(), full_name="Shop", email=f"shop{uuid.uuid4().hex[:6]}@example.com")
            db.add_all([owner, shop])
            await db.commit()
            settings.platform_admin_emails = owner.email

            happy = await fb.submit_feedback(fb.FeedbackIn(rating=5, comment="  Saves me hours ", allow_public=True,
                                                          public_name="Amina", public_business="Amina Shop",
                                                          public_location="Kigali"), shop, db)
            private = await fb.submit_feedback(fb.FeedbackIn(rating=2, comment="Import was confusing"), shop, db)
            with pytest.raises(HTTPException):
                await fb.submit_feedback(fb.FeedbackIn(rating=4, allow_public=True), shop, db)

            # Nothing is public until the owner publishes it, but the average already counts both ratings.
            pub = await fb.public_reviews(30, db)
            assert pub.count == 2 and pub.average == 3.5 and pub.reviews == []

            with pytest.raises(HTTPException) as no_consent:
                await fb.admin_set_status(uuid.UUID(private["id"]), fb.StatusUpdate(status="published"), owner, db)
            assert no_consent.value.status_code == 409
            await fb.admin_set_status(uuid.UUID(happy["id"]), fb.StatusUpdate(status="published"), owner, db)
            pub = await fb.public_reviews(30, db)
            assert [r.name for r in pub.reviews] == ["Amina"] and pub.reviews[0].comment == "Saves me hours"

            with pytest.raises(HTTPException) as not_admin:
                fb.require_platform_admin(shop)
            assert not_admin.value.status_code == 403

            exported = json.loads((await fb.admin_export_feedback(None, owner, db)).body)
            assert exported["count"] == 2
            assert {f["rating"] for f in exported["feedback"]} == {5, 2}
            assert "user_email" not in exported["feedback"][0]
            status = await fb.feedback_status(shop, db)
            assert status.last_submitted_at is not None and status.is_platform_admin is False
        await engine.dispose()

    asyncio.run(run())
