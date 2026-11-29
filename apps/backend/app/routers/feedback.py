"""Feedback and reviews from BusinessIQ's own customers (the businesses using it).

* Any signed-in user can rate BusinessIQ (1-5) and say what works and what doesn't.
* A review is shown publicly ONLY when its author ticked the consent box AND the
  platform owner chose to publish it. The public average counts every rating, not
  just the published ones, so the score shown is the honest one.
* The platform owner (PLATFORM_ADMIN_EMAILS) can list, publish or hide feedback and
  download all of it as JSON, e.g. for sentiment analysis.
"""
import uuid
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user
from app.config import settings
from app.database import get_db
from app.models.feedback import PlatformFeedback
from app.models.organization import Organization
from app.models.user import OrganizationUser, User
from app.security import check_user_limit

router = APIRouter(prefix="/api/v1", tags=["feedback"])

Kind = Literal["review", "problem", "idea"]
Status = Literal["new", "published", "hidden"]


def _clean(value: str | None, limit: int) -> str | None:
    if value is None:
        return None
    value = " ".join(value.split())
    return value[:limit] or None


class FeedbackIn(BaseModel):
    rating: int = Field(ge=1, le=5)
    kind: Kind = "review"
    comment: str | None = Field(default=None, max_length=2000)
    allow_public: bool = False
    public_name: str | None = Field(default=None, max_length=80)
    public_business: str | None = Field(default=None, max_length=120)
    public_location: str | None = Field(default=None, max_length=80)
    organization_id: uuid.UUID | None = None
    page: str | None = Field(default=None, max_length=120)

    @field_validator("comment")
    @classmethod
    def _comment(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        return v or None


class FeedbackStatus(BaseModel):
    last_submitted_at: datetime | None
    account_created_at: datetime | None
    is_platform_admin: bool


class PublicReview(BaseModel):
    rating: int
    comment: str | None
    name: str | None
    business: str | None
    location: str | None
    date: datetime


class PublicReviews(BaseModel):
    average: float | None
    count: int
    distribution: dict[str, int]
    reviews: list[PublicReview]


class AdminFeedback(BaseModel):
    id: uuid.UUID
    created_at: datetime
    rating: int
    kind: str
    comment: str | None
    allow_public: bool
    public_name: str | None
    public_business: str | None
    public_location: str | None
    status: str
    published_at: datetime | None
    page: str | None
    user_email: str | None
    business_name: str | None
    industry: str | None
    country: str | None


class StatusUpdate(BaseModel):
    status: Status


def require_platform_admin(user: User = Depends(get_current_user)) -> User:
    if user.email.lower() not in settings.platform_admin_list:
        raise HTTPException(status_code=403, detail="Only the BusinessIQ owner can see this")
    return user


@router.post("/feedback", status_code=201)
async def submit_feedback(
    body: FeedbackIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    check_user_limit("import", f"feedback:{user.id}")
    organization_id = None
    if body.organization_id is not None:
        member = await db.scalar(
            select(OrganizationUser.id).where(
                OrganizationUser.organization_id == body.organization_id,
                OrganizationUser.user_id == user.id,
                OrganizationUser.revoked_at.is_(None),
            )
        )
        organization_id = body.organization_id if member else None
    if body.allow_public and not _clean(body.public_name, 80):
        raise HTTPException(status_code=422, detail="Add the name to show with your review, or untick the box.")
    item = PlatformFeedback(
        id=uuid.uuid4(),
        user_id=user.id,
        organization_id=organization_id,
        rating=body.rating,
        kind=body.kind,
        comment=body.comment,
        allow_public=body.allow_public,
        public_name=_clean(body.public_name, 80) if body.allow_public else None,
        public_business=_clean(body.public_business, 120) if body.allow_public else None,
        public_location=_clean(body.public_location, 80) if body.allow_public else None,
        page=_clean(body.page, 120),
        created_at=datetime.utcnow(),
    )
    db.add(item)
    await db.commit()
    return {"id": str(item.id)}


@router.get("/feedback/status", response_model=FeedbackStatus)
async def feedback_status(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    last = await db.scalar(select(func.max(PlatformFeedback.created_at)).where(PlatformFeedback.user_id == user.id))
    return FeedbackStatus(
        last_submitted_at=last,
        account_created_at=user.created_at,
        is_platform_admin=user.email.lower() in settings.platform_admin_list,
    )


@router.get("/public/reviews", response_model=PublicReviews)
async def public_reviews(limit: int = Query(default=30, ge=1, le=100), db: AsyncSession = Depends(get_db)):
    """No sign-in needed: for BusinessIQ's website."""
    counts = (
        await db.execute(
            select(PlatformFeedback.rating, func.count())
            .where(PlatformFeedback.kind == "review")
            .group_by(PlatformFeedback.rating)
        )
    ).all()
    distribution = {str(r): 0 for r in range(1, 6)}
    for rating, n in counts:
        distribution[str(rating)] = n
    total = sum(distribution.values())
    average = round(sum(int(r) * n for r, n in distribution.items()) / total, 1) if total else None
    rows = (
        await db.execute(
            select(PlatformFeedback)
            .where(and_(PlatformFeedback.status == "published", PlatformFeedback.allow_public.is_(True)))
            .order_by(PlatformFeedback.published_at.desc().nulls_last(), PlatformFeedback.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()
    reviews = [
        PublicReview(
            rating=r.rating, comment=r.comment, name=r.public_name, business=r.public_business,
            location=r.public_location, date=r.created_at,
        )
        for r in rows
    ]
    return PublicReviews(average=average, count=total, distribution=distribution, reviews=reviews)


async def _admin_rows(db: AsyncSession, status: str | None, days: int | None) -> list[AdminFeedback]:
    stmt = (
        select(PlatformFeedback, User.email, Organization.name, Organization.industry, Organization.country)
        .outerjoin(User, User.id == PlatformFeedback.user_id)
        .outerjoin(Organization, Organization.id == PlatformFeedback.organization_id)
        .order_by(PlatformFeedback.created_at.desc())
    )
    if status:
        stmt = stmt.where(PlatformFeedback.status == status)
    if days:
        stmt = stmt.where(PlatformFeedback.created_at >= datetime.utcnow() - timedelta(days=days))
    out = []
    for f, email, business, industry, country in (await db.execute(stmt)).all():
        out.append(AdminFeedback(
            id=f.id, created_at=f.created_at, rating=f.rating, kind=f.kind, comment=f.comment,
            allow_public=f.allow_public, public_name=f.public_name, public_business=f.public_business,
            public_location=f.public_location, status=f.status, published_at=f.published_at, page=f.page,
            user_email=email, business_name=business, industry=industry, country=country,
        ))
    return out


@router.get("/admin/feedback", response_model=list[AdminFeedback])
async def admin_list_feedback(
    status: Status | None = None,
    _: User = Depends(require_platform_admin),
    db: AsyncSession = Depends(get_db),
):
    return await _admin_rows(db, status, None)


@router.patch("/admin/feedback/{feedback_id}", response_model=AdminFeedback)
async def admin_set_status(
    feedback_id: uuid.UUID,
    body: StatusUpdate,
    _: User = Depends(require_platform_admin),
    db: AsyncSession = Depends(get_db),
):
    item = await db.get(PlatformFeedback, feedback_id, with_for_update=True)
    if item is None:
        raise HTTPException(status_code=404, detail="Feedback not found")
    if body.status == "published" and not item.allow_public:
        raise HTTPException(status_code=409, detail="This customer did not agree to have their review shown publicly.")
    item.status = body.status
    item.published_at = datetime.utcnow() if body.status == "published" else None
    await db.commit()
    rows = [r for r in await _admin_rows(db, None, None) if r.id == feedback_id]
    return rows[0]


@router.get("/admin/feedback/export")
async def admin_export_feedback(
    days: int | None = Query(default=None, ge=1, le=3650),
    _: User = Depends(require_platform_admin),
    db: AsyncSession = Depends(get_db),
):
    """Every piece of feedback as a JSON file. Customer emails are left out."""
    rows = await _admin_rows(db, None, days)
    data = {
        "exported_at": datetime.utcnow().isoformat() + "Z",
        "count": len(rows),
        "feedback": [
            {
                "id": str(r.id), "created_at": r.created_at.isoformat() + "Z", "rating": r.rating,
                "kind": r.kind, "text": r.comment, "allow_public": r.allow_public, "status": r.status,
                "business_industry": r.industry, "business_country": r.country, "page": r.page,
            }
            for r in rows
        ],
    }
    name = f"businessiq-feedback-{datetime.utcnow():%Y-%m-%d}.json"
    return JSONResponse(data, headers={"Content-Disposition": f'attachment; filename="{name}"'})
