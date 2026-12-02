"""Business Health: the five-area assessment, the owner's targets, and the daily history."""
from datetime import date, datetime, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.health import BusinessTargets, HealthSnapshot
from app.models.organization import Organization
from app.permissions import OrgContext, require_permission
from app.routers.analytics import business_today
from app.services import health as H
from app.services.audit import record_audit_event

router = APIRouter(prefix="/api/v1/health", tags=["health"])


@router.get("")
async def get_health(
    as_of: date | None = Query(default=None),
    ctx: OrgContext = Depends(require_permission("reports.view")),
    db: AsyncSession = Depends(get_db),
):
    """Today's assessment (provisional) or a past day's. Viewing today also saves today's
    provisional snapshot and finalises earlier days, so the history fills in by itself."""
    org = await db.get(Organization, ctx.organization_id)
    today = await business_today(db, ctx.organization_id)
    day = as_of or today
    if day > today:
        raise HTTPException(422, "The date can't be in the future.")
    if day == today:
        await H.finalize_past(db, org, today)
    report = await H.assess(db, org, day, today)
    if day == today:
        await H.save_snapshot(db, org.id, report, final=False)
    return report


@router.get("/history")
async def history(
    days: int = Query(default=30, ge=1, le=365),
    ctx: OrgContext = Depends(require_permission("reports.view")),
    db: AsyncSession = Depends(get_db),
):
    today = await business_today(db, ctx.organization_id)
    rows = (await db.execute(select(HealthSnapshot).where(
        HealthSnapshot.organization_id == ctx.organization_id, HealthSnapshot.day > today - timedelta(days=days))
        .order_by(HealthSnapshot.day))).scalars().all()
    return {"days": [{"day": r.day.isoformat(), "overall": r.overall, "statuses": r.statuses, "figures": r.figures,
                      "final": r.final} for r in rows]}


class TargetsIn(BaseModel):
    net_margin: float | None = Field(default=None, ge=-100, le=100)
    gross_margin: float | None = Field(default=None, ge=-100, le=100)
    cash_buffer_days: int = Field(default=30, ge=1, le=365)
    supplier_terms_days: int = Field(default=30, ge=0, le=365)


@router.put("/targets")
async def put_targets(
    body: TargetsIn,
    ctx: OrgContext = Depends(require_permission("settings.manage")),
    db: AsyncSession = Depends(get_db),
):
    t = await db.get(BusinessTargets, ctx.organization_id)
    if t is None:
        t = BusinessTargets(organization_id=ctx.organization_id)
        db.add(t)
    t.net_margin_target = None if body.net_margin is None else Decimal(str(body.net_margin))
    t.gross_margin_target = None if body.gross_margin is None else Decimal(str(body.gross_margin))
    t.cash_buffer_days = body.cash_buffer_days
    t.supplier_terms_days = body.supplier_terms_days
    t.updated_at = datetime.utcnow()
    t.updated_by = ctx.user.id
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action="health.targets",
                       target_type="organization", target_id=ctx.organization_id, details=body.model_dump())
    await db.commit()
    return body.model_dump()
