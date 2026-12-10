"""Platform billing: what a business pays BusinessIQ.

While BILLING_ENABLED=false (early access) everything here reports free access
and the checkout/portal endpoints refuse politely. When you are ready to charge,
set BILLING_ENABLED=true plus the STRIPE_* variables (see SETUP_GUIDE.md).
"""
import logging
from datetime import datetime, timezone

import stripe
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.models.billing import StripeEvent
from app.models.organization import Organization
from app.permissions import OrgContext, get_org_context
from app.plans import FEATURES, PLAN_ORDER, PLANS, effective_plan
from app.subscriptions import access_summary

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/billing", tags=["billing"])

# Stripe subscription status -> our organization.subscription_status
STRIPE_STATUS_MAP = {
    "active": "active",
    "trialing": "active",
    "past_due": "past_due",
    "unpaid": "past_due",
    "incomplete": "pending_payment",
    "incomplete_expired": "canceled",
    "canceled": "canceled",
    "paused": "canceled",
}


class PlanOut(BaseModel):
    key: str
    name: str
    price_usd: int
    tagline: str
    features: list[str]
    max_users: int
    max_extra_currencies: int


class BillingStatusOut(BaseModel):
    plan: str                    # the plan the business chose / pays for
    effective_plan: str          # whose features apply now (everything during the pilot or a trial)
    features: list[str]
    max_users: int
    max_extra_currencies: int
    billing_enabled: bool
    free_access: bool
    subscription_status: str
    trial_ends_at: datetime | None
    trial_days_remaining: int | None
    has_access: bool
    phone_verification_required: bool
    can_manage_billing: bool
    has_stripe_customer: bool


class RedirectOut(BaseModel):
    url: str


def _stripe_client() -> stripe.StripeClient:
    if not settings.billing_enabled:
        raise HTTPException(status_code=409, detail="BusinessIQ is free during early access; no payment is needed")
    if not settings.stripe_secret_key or not settings.stripe_price_id:
        logger.error("BILLING_ENABLED=true but STRIPE_SECRET_KEY / STRIPE_PRICE_ID are missing")
        raise HTTPException(status_code=503, detail="Billing is temporarily unavailable")
    return stripe.StripeClient(settings.stripe_secret_key)


def _require_billing_manager(ctx: OrgContext) -> None:
    if not ctx.can("billing.manage"):
        raise HTTPException(status_code=403, detail="Only the business owner can manage billing")


@router.get("/status", response_model=BillingStatusOut)
async def billing_status(
    ctx: OrgContext = Depends(get_org_context),
    db: AsyncSession = Depends(get_db),
):
    org = await db.get(Organization, ctx.organization_id)
    summary = access_summary(
        phone_verified=ctx.phone_verified,
        subscription_status=ctx.subscription_status,
        trial_ends_at=ctx.trial_ends_at,
    )
    eff = effective_plan(ctx.subscription_status, ctx.plan)
    return BillingStatusOut(
        plan=ctx.plan, effective_plan=eff, features=sorted(PLANS[eff].features),
        max_users=PLANS[eff].max_users, max_extra_currencies=PLANS[eff].max_extra_currencies,
        **summary,
        can_manage_billing=ctx.can("billing.manage"),
        has_stripe_customer=bool(org and org.stripe_customer_id),
    )


@router.get("/plans")
async def list_plans(_: OrgContext = Depends(get_org_context)):
    """Every plan with its price, features and limits, cheapest first, plus what each feature means."""
    return {
        "plans": [PlanOut(key=p.key, name=p.name, price_usd=p.price_usd, tagline=p.tagline, features=[f for f in FEATURES if f in p.features],
                          max_users=p.max_users, max_extra_currencies=p.max_extra_currencies) for p in (PLANS[k] for k in PLAN_ORDER)],
        "feature_names": FEATURES,
    }


class PlanChangeIn(BaseModel):
    plan: str


@router.post("/plan")
async def change_plan(
    body: PlanChangeIn,
    ctx: OrgContext = Depends(get_org_context),
    db: AsyncSession = Depends(get_db),
):
    """The owner moves between Simple Business and Full Business. Nothing is ever deleted: on Simple,
    Full-only pages are locked and their records are kept for when the business moves back."""
    _require_billing_manager(ctx)
    if body.plan not in PLANS:
        raise HTTPException(422, "Choose Simple Business or Full Business.")
    org = await db.scalar(select(Organization).where(Organization.id == ctx.organization_id).with_for_update())
    if org is None:
        raise HTTPException(404, "Business not found")
    upgrading = PLAN_ORDER.index(body.plan) > PLAN_ORDER.index(effective_plan(org.subscription_status, org.plan))
    if upgrading and settings.billing_enabled and org.subscription_status != "active":
        raise HTTPException(402, "Start your subscription on this page first, then switch to Full Business.")
    old = org.plan
    org.plan = body.plan
    from app.services.audit import record_audit_event
    record_audit_event(db, organization_id=org.id, actor_user_id=ctx.user.id, action="billing.plan_changed",
                       target_type="organization", target_id=org.id, details={"from": old, "to": body.plan})
    await db.commit()
    return {"plan": org.plan, "name": PLANS[org.plan].name}


@router.post("/checkout-session", response_model=RedirectOut)
async def create_checkout_session(
    ctx: OrgContext = Depends(get_org_context),
    db: AsyncSession = Depends(get_db),
):
    _require_billing_manager(ctx)
    client = _stripe_client()
    org = await db.scalar(
        select(Organization).where(Organization.id == ctx.organization_id).with_for_update()
    )
    if org is None:
        raise HTTPException(status_code=404, detail="Business not found")
    if org.subscription_status == "active":
        raise HTTPException(status_code=409, detail="This business already has an active subscription")

    try:
        if not org.stripe_customer_id:
            customer = await run_in_threadpool(
                client.v1.customers.create,
                {
                    "email": ctx.user.email,
                    "name": org.name,
                    "metadata": {"organization_id": str(org.id)},
                },
                {"idempotency_key": f"customer-{org.id}"},
            )
            org.stripe_customer_id = customer.id
            await db.commit()

        session = await run_in_threadpool(
            client.v1.checkout.sessions.create,
            {
                "mode": "subscription",
                "customer": org.stripe_customer_id,
                "line_items": [{"price": settings.stripe_price_id, "quantity": 1}],
                "client_reference_id": str(org.id),
                "metadata": {"organization_id": str(org.id)},
                "subscription_data": {"metadata": {"organization_id": str(org.id)}},
                "success_url": f"{settings.app_url.rstrip('/')}/billing?checkout=success",
                "cancel_url": f"{settings.app_url.rstrip('/')}/billing?checkout=cancelled",
                "allow_promotion_codes": True,
            },
        )
    except stripe.StripeError as exc:
        logger.warning("Stripe checkout failed: %s", type(exc).__name__)
        raise HTTPException(status_code=502, detail="Could not start checkout. Please try again.") from exc
    return RedirectOut(url=session.url)


@router.post("/portal-session", response_model=RedirectOut)
async def create_portal_session(
    ctx: OrgContext = Depends(get_org_context),
    db: AsyncSession = Depends(get_db),
):
    _require_billing_manager(ctx)
    client = _stripe_client()
    org = await db.get(Organization, ctx.organization_id)
    if org is None or not org.stripe_customer_id:
        raise HTTPException(status_code=409, detail="Start a subscription first")
    try:
        session = await run_in_threadpool(
            client.v1.billing_portal.sessions.create,
            {
                "customer": org.stripe_customer_id,
                "return_url": f"{settings.app_url.rstrip('/')}/billing",
            },
        )
    except stripe.StripeError as exc:
        logger.warning("Stripe portal failed: %s", type(exc).__name__)
        raise HTTPException(status_code=502, detail="Could not open the billing portal") from exc
    return RedirectOut(url=session.url)


async def _organization_for(db: AsyncSession, obj: dict) -> Organization | None:
    metadata = obj.get("metadata") or {}
    org_id = metadata.get("organization_id") or obj.get("client_reference_id")
    if org_id:
        try:
            org = await db.scalar(
                select(Organization).where(Organization.id == org_id).with_for_update()
            )
        except Exception:
            org = None
        if org is not None:
            return org
    customer = obj.get("customer")
    if customer:
        return await db.scalar(
            select(Organization).where(Organization.stripe_customer_id == customer).with_for_update()
        )
    return None


def apply_subscription_event(org: Organization, event_type: str, obj: dict) -> None:
    """Pure state change for one Stripe event (unit-tested)."""
    if event_type == "checkout.session.completed":
        if obj.get("customer") and not org.stripe_customer_id:
            org.stripe_customer_id = obj["customer"]
        if obj.get("subscription"):
            org.stripe_subscription_id = obj["subscription"]
        if obj.get("payment_status") in {"paid", "no_payment_required"}:
            org.subscription_status = "active"
    elif event_type in {"customer.subscription.created", "customer.subscription.updated"}:
        org.stripe_subscription_id = obj.get("id") or org.stripe_subscription_id
        org.subscription_status = STRIPE_STATUS_MAP.get(obj.get("status", ""), org.subscription_status)
    elif event_type == "customer.subscription.deleted":
        org.subscription_status = "canceled"
    elif event_type == "invoice.payment_failed":
        org.subscription_status = "past_due"


@router.post("/webhook", include_in_schema=False)
async def stripe_webhook(request: Request, db: AsyncSession = Depends(get_db)):
    secret = settings.stripe_platform_webhook_secret
    if not secret:
        raise HTTPException(status_code=503, detail="Webhook not configured")
    payload = await request.body()
    signature = request.headers.get("stripe-signature", "")
    try:
        event = stripe.Webhook.construct_event(payload, signature, secret)
    except (ValueError, stripe.SignatureVerificationError):
        raise HTTPException(status_code=400, detail="Invalid signature")

    # Each Stripe event is processed exactly once.
    db.add(StripeEvent(id=event["id"], event_type=event["type"], received_at=datetime.now(timezone.utc).replace(tzinfo=None)))
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        return {"received": True, "duplicate": True}

    obj = event["data"]["object"]
    obj = obj.to_dict() if hasattr(obj, "to_dict") else dict(obj)
    org = await _organization_for(db, obj)
    if org is not None:
        apply_subscription_event(org, event["type"], obj)
    else:
        logger.info("Stripe event %s has no matching business", event["type"])
    await db.commit()
    return {"received": True}
