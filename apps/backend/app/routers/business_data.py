"""Settings > Your data: download everything, or delete the business (owner only)."""
import time
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.auth import AuthPayload, get_auth_payload
from app.database import get_db
from app.models.organization import Organization
from app.permissions import OrgContext, get_org_context
from app.security import check_user_limit
from app.services.audit import record_audit_event
from app.services.business_data import GRACE_DAYS, build_export_zip, reset_records, scheduled_for
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/api/v1/business-data", tags=["business data"])

RECENT_SIGN_IN_SECONDS = 15 * 60


class DeletionState(BaseModel):
    scheduled_for: datetime | None
    requested_at: datetime | None
    grace_days: int = GRACE_DAYS


class DeletionRequest(BaseModel):
    confirm_name: str = Field(min_length=1, max_length=200)


def _owner(ctx: OrgContext) -> None:
    if not ctx.is_owner:
        raise HTTPException(status_code=403, detail="Only the business owner can do this")


@router.get("/export")
async def export_business_data(ctx: OrgContext = Depends(get_org_context), db: AsyncSession = Depends(get_db)):
    _owner(ctx)
    check_user_limit("import", f"export:{ctx.user.id}")
    data, filename = await build_export_zip(db, ctx.organization_id)
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action="data.exported",
                       target_type="organization", target_id=ctx.organization_id, details={"bytes": len(data)})
    await db.commit()
    return Response(data, media_type="application/zip", headers={
        "Content-Disposition": f'attachment; filename="{filename}"',
        "Cache-Control": "no-store",
    })


@router.post("/reset", status_code=204)
async def start_fresh(
    body: DeletionRequest,
    ctx: OrgContext = Depends(get_org_context),
    payload: AuthPayload = Depends(get_auth_payload),
    db: AsyncSession = Depends(get_db),
):
    _owner(ctx)
    if payload.issued_at is None or time.time() - payload.issued_at > RECENT_SIGN_IN_SECONDS:
        raise HTTPException(status_code=401, detail="For your safety, enter your password again.")
    org = await db.get(Organization, ctx.organization_id, with_for_update=True)
    if " ".join(body.confirm_name.split()).lower() != " ".join(org.name.split()).lower():
        raise HTTPException(status_code=422, detail="The name you typed doesn't match the business name.")
    await reset_records(db, org.id)
    record_audit_event(db, organization_id=org.id, actor_user_id=ctx.user.id, action="organization.records_reset",
                       target_type="organization", target_id=org.id, details={})
    await db.commit()


@router.get("/deletion", response_model=DeletionState)
async def deletion_state(ctx: OrgContext = Depends(get_org_context), db: AsyncSession = Depends(get_db)):
    org = await db.get(Organization, ctx.organization_id)
    return DeletionState(scheduled_for=org.deletion_scheduled_for, requested_at=org.deletion_requested_at)


@router.post("/deletion", response_model=DeletionState)
async def request_deletion(
    body: DeletionRequest,
    ctx: OrgContext = Depends(get_org_context),
    payload: AuthPayload = Depends(get_auth_payload),
    db: AsyncSession = Depends(get_db),
):
    _owner(ctx)
    if payload.issued_at is None or time.time() - payload.issued_at > RECENT_SIGN_IN_SECONDS:
        raise HTTPException(status_code=401, detail="For your safety, enter your password again to delete this business.")
    org = await db.get(Organization, ctx.organization_id, with_for_update=True)
    if " ".join(body.confirm_name.split()).lower() != " ".join(org.name.split()).lower():
        raise HTTPException(status_code=422, detail="The name you typed doesn't match the business name.")
    if org.deletion_scheduled_for is None:
        org.deletion_requested_at = datetime.utcnow()
        org.deletion_requested_by_user_id = ctx.user.id
        org.deletion_scheduled_for = scheduled_for(org.deletion_requested_at)
        record_audit_event(db, organization_id=org.id, actor_user_id=ctx.user.id, action="organization.deletion_requested",
                           target_type="organization", target_id=org.id,
                           details={"scheduled_for": org.deletion_scheduled_for.isoformat()})
        await db.commit()
    return DeletionState(scheduled_for=org.deletion_scheduled_for, requested_at=org.deletion_requested_at)


@router.delete("/deletion", response_model=DeletionState)
async def cancel_deletion(ctx: OrgContext = Depends(get_org_context), db: AsyncSession = Depends(get_db)):
    _owner(ctx)
    org = await db.get(Organization, ctx.organization_id, with_for_update=True)
    if org.deletion_scheduled_for is not None:
        org.deletion_scheduled_for = None
        org.deletion_requested_at = None
        org.deletion_requested_by_user_id = None
        record_audit_event(db, organization_id=org.id, actor_user_id=ctx.user.id, action="organization.deletion_cancelled",
                           target_type="organization", target_id=org.id, details={})
        await db.commit()
    return DeletionState(scheduled_for=None, requested_at=None)
