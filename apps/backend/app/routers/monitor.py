"""Pilot monitor: what is going wrong and how each shop is doing, for the BusinessIQ owner.

* POST /api/v1/monitor/problems: the web app reports crashes and failed requests.
* GET  /api/v1/admin/pilot: owner-only overview (PLATFORM_ADMIN_EMAILS).
"""
import uuid
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user
from app.database import get_db
from app.models.accounting import JournalEntry
from app.models.billing import AssistantUsage
from app.models.feedback import PlatformFeedback
from app.models.inventory import InventoryTransaction
from app.models.monitor import AppProblem
from app.models.organization import Organization
from app.models.product import Product
from app.models.user import OrganizationUser, User
from app.routers.feedback import require_platform_admin
from app.security import check_user_limit
from app.services.monitor import record_problem

router = APIRouter(prefix="/api/v1", tags=["monitor"])

MAX_SHOPS = 100


class ProblemIn(BaseModel):
    where: str = Field(min_length=1, max_length=200)
    kind: str = Field(min_length=1, max_length=100)
    message: str = Field(default="", max_length=500)
    count: int = Field(default=1, ge=1, le=100)


class ProblemsIn(BaseModel):
    organization_id: uuid.UUID | None = None
    problems: list[ProblemIn] = Field(min_length=1, max_length=20)


@router.post("/monitor/problems", status_code=202)
async def report_problems(
    body: ProblemsIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """The web app reports what went wrong on someone's screen. Details are scrubbed before storing."""
    check_user_limit("import", f"monitor:{user.id}")
    org = body.organization_id
    if org is not None:
        member = await db.scalar(
            select(OrganizationUser.id).where(
                OrganizationUser.organization_id == org,
                OrganizationUser.user_id == user.id,
                OrganizationUser.revoked_at.is_(None),
            )
        )
        if member is None:
            org = None  # never attach a report to a business the person isn't in
    await db.close()
    for p in body.problems:
        await record_problem("app", p.where, p.kind, p.message, organization_id=org, user_id=user.id, count=p.count)
    return {"received": len(body.problems)}


def _status(last_activity: datetime | None, now: datetime) -> str:
    if last_activity is None:
        return "not started"
    idle = now - last_activity
    if idle <= timedelta(days=1):
        return "active"
    if idle <= timedelta(days=3):
        return "quiet"
    return "inactive"


@router.get("/admin/pilot")
async def pilot_overview(
    _: User = Depends(require_platform_admin),
    db: AsyncSession = Depends(get_db),
):
    """How each shop is doing: activity, record-keeping problems, assistant use and errors."""
    from app.routers.analytics import gather_data_check

    now = datetime.utcnow()
    week_ago = now - timedelta(days=7)

    activity = (
        select(JournalEntry.organization_id.label("org"), func.max(JournalEntry.created_at).label("at"))
        .group_by(JournalEntry.organization_id)
        .union_all(
            select(InventoryTransaction.organization_id, func.max(InventoryTransaction.created_at))
            .group_by(InventoryTransaction.organization_id)
        )
        .subquery()
    )
    last_active = dict((await db.execute(select(activity.c.org, func.max(activity.c.at)).group_by(activity.c.org))).all())
    entries_7 = dict((await db.execute(
        select(JournalEntry.organization_id, func.count()).where(JournalEntry.created_at >= week_ago).group_by(JournalEntry.organization_id)
    )).all())
    members = dict((await db.execute(
        select(OrganizationUser.organization_id, func.count()).where(OrganizationUser.revoked_at.is_(None)).group_by(OrganizationUser.organization_id)
    )).all())
    products = dict((await db.execute(
        select(Product.organization_id, func.count()).where(Product.is_active.is_(True)).group_by(Product.organization_id)
    )).all())
    ai_7 = dict((await db.execute(
        select(AssistantUsage.organization_id, func.sum(AssistantUsage.message_count))
        .where(AssistantUsage.usage_date >= week_ago.date()).group_by(AssistantUsage.organization_id)
    )).all())
    errors_7 = dict((await db.execute(
        select(AppProblem.organization_id, func.sum(AppProblem.count)).where(AppProblem.last_seen_at >= week_ago).group_by(AppProblem.organization_id)
    )).all())
    reports = dict((await db.execute(
        select(PlatformFeedback.organization_id, func.count())
        .where(PlatformFeedback.kind == "problem", PlatformFeedback.status == "new").group_by(PlatformFeedback.organization_id)
    )).all())

    orgs = (await db.execute(
        select(Organization).where(Organization.deleted_at.is_(None))
        .order_by(Organization.created_at.desc()).limit(MAX_SHOPS)
    )).scalars().all()

    shops = []
    for o in orgs:
        try:
            check = await gather_data_check(db, o.id)
            fixes = [c["title"] for c in check["checks"] if c["status"] == "fix" or (c["status"] == "info" and c["key"] in ("products", "sales"))]
            days = check["readiness"]["recorded_days"]
        except Exception:  # noqa: BLE001 - one shop's bad data must not hide the others
            await db.rollback()
            fixes, days = ["Data check could not run for this shop"], None
        seen = last_active.get(o.id)
        shops.append({
            "id": str(o.id),
            "name": o.name,
            "plan": o.plan,
            "subscription_status": o.subscription_status,
            "created_at": o.created_at,
            "status": _status(seen, now),
            "last_activity_at": seen,
            "members": members.get(o.id, 0),
            "products": products.get(o.id, 0),
            "entries_last_7_days": entries_7.get(o.id, 0),
            "days_with_sales": days,
            "to_fix": fixes,
            "assistant_messages_last_7_days": int(ai_7.get(o.id) or 0),
            "errors_last_7_days": int(errors_7.get(o.id) or 0),
            "open_problem_reports": reports.get(o.id, 0),
        })
    order = {"active": 0, "quiet": 1, "inactive": 2, "not started": 3}
    shops.sort(key=lambda s: (order[s["status"]], -(s["errors_last_7_days"])))

    names = {o.id: o.name for o in orgs}
    recent = (await db.execute(select(AppProblem).order_by(AppProblem.last_seen_at.desc()).limit(50))).scalars().all()
    problems = [{
        "source": p.source, "where": p.where, "kind": p.kind, "message": p.message, "count": p.count,
        "shop": names.get(p.organization_id) if p.organization_id else None,
        "first_seen_at": p.first_seen_at, "last_seen_at": p.last_seen_at,
    } for p in recent]

    return {
        "as_of": now,
        "summary": {
            "shops": len(shops),
            "active_today": sum(1 for s in shops if s["status"] == "active"),
            "errors_last_7_days": int(sum(int(v or 0) for v in errors_7.values())),
            "open_problem_reports": int(sum(reports.values())),
        },
        "shops": shops,
        "problems": problems,
    }


class PlanSet(BaseModel):
    plan: str = Field(pattern="^(starter|growth|pro)$")
    status: str = Field(default="active", pattern="^(active|trialing|past_due|canceled)$")


@router.patch("/admin/organizations/{organization_id}/plan")
async def set_plan(
    organization_id: uuid.UUID,
    body: PlanSet,
    admin: User = Depends(require_platform_admin),
    db: AsyncSession = Depends(get_db),
):
    """Owner only: put a business on a plan, e.g. after it paid by mobile money."""
    from app.services.audit import record_audit_event

    org = await db.get(Organization, organization_id, with_for_update=True)
    if org is None or org.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Business not found")
    before = (org.plan, org.subscription_status)
    org.plan, org.subscription_status = body.plan, body.status
    record_audit_event(db, organization_id=org.id, actor_user_id=admin.id, action="billing.plan_changed",
                       target_type="organization", target_id=org.id,
                       details={"from": {"plan": before[0], "status": before[1]}, "to": {"plan": body.plan, "status": body.status}})
    await db.commit()
    return {"id": str(org.id), "plan": org.plan, "subscription_status": org.subscription_status}
