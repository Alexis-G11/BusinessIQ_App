import uuid
from dataclasses import dataclass
from datetime import datetime, timezone

from fastapi import Depends, Header, HTTPException
from sqlalchemy import ARRAY, String, func, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user
from app.config import settings
from app.database import get_db
from app.models.organization import Organization
from app.models.role import Permission, RolePermission, UserRole
from app.models.user import OrganizationUser, User
from app.subscriptions import has_feature_access


@dataclass(frozen=True)
class OrgContext:
    """Everything a route needs to know: who is calling, for which business, and what they may do."""
    user: User
    organization_id: uuid.UUID
    is_owner: bool
    permissions: frozenset[str]
    phone_verified: bool
    subscription_status: str
    trial_ends_at: datetime | None
    currency: str
    currency_exponent: int
    plan: str = "starter"

    def can(self, code: str) -> bool:
        # Owners can do everything in their own business.
        return self.is_owner or code in self.permissions


async def get_org_context(
    x_organization_id: str | None = Header(default=None),  # read from the "X-Organization-Id" header
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> OrgContext:
    """Dependency: work out which business this request is for and what the user may do in it."""
    # One round trip: every active membership with its business and the permission
    # codes the user holds there (the database may be far away, so trips are costly).
    codes_subquery = (
        select(func.coalesce(func.array_agg(Permission.code), literal([], ARRAY(String))))
        .select_from(Permission)
        .join(RolePermission, RolePermission.permission_id == Permission.id)
        .join(UserRole, UserRole.role_id == RolePermission.role_id)
        .where(
            UserRole.user_id == user.id,
            UserRole.organization_id == OrganizationUser.organization_id,
        )
        .correlate(OrganizationUser)
        .scalar_subquery()
    )
    rows = (
        await db.execute(
            select(OrganizationUser, Organization, codes_subquery)
            .join(Organization, Organization.id == OrganizationUser.organization_id)
            .where(
                OrganizationUser.user_id == user.id,
                OrganizationUser.revoked_at.is_(None),
            )
        )
    ).all()

    # Pick the business.
    if x_organization_id:
        try:
            wanted = uuid.UUID(x_organization_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="X-Organization-Id is not a valid ID")
        row = next((r for r in rows if r[0].organization_id == wanted), None)
        if row is None:
            # Same message whether the business exists or not: don't reveal which IDs are real.
            raise HTTPException(status_code=403, detail="You do not belong to this business")
    elif len(rows) == 1:
        row = rows[0]
    elif not rows:
        raise HTTPException(status_code=403, detail="You do not belong to any business")
    else:
        raise HTTPException(status_code=400, detail="X-Organization-Id header is required")

    membership, organization, permission_codes = row
    codes = frozenset(permission_codes or ())

    return OrgContext(
        user=user,
        organization_id=membership.organization_id,
        is_owner=membership.is_owner,
        permissions=codes,
        phone_verified=user.phone_verified,
        subscription_status=organization.subscription_status,
        trial_ends_at=organization.trial_ends_at,
        currency=organization.currency,
        currency_exponent=organization.currency_exponent,
        plan=organization.plan or "starter",
    )


def require_permission(code: str):
    """Build a dependency that rejects the request unless the user holds this permission."""

    async def checker(
        ctx: OrgContext = Depends(get_org_context),
    ) -> OrgContext:
        if not has_feature_access(
            phone_verified=ctx.phone_verified,
            subscription_status=ctx.subscription_status,
            trial_ends_at=ctx.trial_ends_at,
            now=datetime.now(timezone.utc),
            billing_enabled=settings.billing_enabled,
            require_phone_verification=settings.require_phone_verification,
        ):
            if settings.require_phone_verification and not ctx.phone_verified:
                detail = "Verify your phone number to use business features"
            else:
                detail = "Your trial has ended. Choose a plan to keep using business features"
            raise HTTPException(status_code=403, detail=detail)
        if not ctx.can(code):
            raise HTTPException(status_code=403, detail="You do not have permission to do this")
        return ctx

    return checker
