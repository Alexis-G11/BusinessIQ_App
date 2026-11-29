import logging
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import AuthPayload, get_auth_payload, get_current_user
from app.database import get_db
from app.models.organization import Organization
from app.models.audit import OrganizationAuditEvent
from app.models.role import Role, UserRole
from app.models.trial_decision import OrganizationTrialDecision
from app.models.user import OrganizationMembershipEvent, OrganizationUser, PhoneTrialClaim, User
from app.money import currency_exponent
from app.permissions import OrgContext, get_org_context
from app.subscriptions import trial_expiry
from app.security import auth_rate_limit
from app.schemas.auth import (
    AccountSetupOut,
    MeResponse,
    OnboardRequest,
    PhoneVerificationRequest,
    ResendConfirmationRequest,
    SignUpRequest,
    UpdateUserRequest,
    UserOut,
)
from app.services.accounting.chart_of_accounts_service import seed_default_chart_of_accounts
from app.supabase_client import supabase_admin
from app.config import settings
from supabase import create_client

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])

SIGNUP_MESSAGE = {"message": "If this account can be created, a confirmation email will be sent. Confirm your email before signing in."}

_USER_ID_FOREIGN_KEYS = text(
    """
    SELECT child_ns.nspname AS schema_name, child.relname AS table_name,
           child_column.attname AS column_name
    FROM pg_constraint AS constraint_row
    JOIN pg_class AS parent ON parent.oid = constraint_row.confrelid
    JOIN pg_namespace AS parent_ns ON parent_ns.oid = parent.relnamespace
    JOIN pg_class AS child ON child.oid = constraint_row.conrelid
    JOIN pg_namespace AS child_ns ON child_ns.oid = child.relnamespace
    JOIN LATERAL unnest(constraint_row.conkey) WITH ORDINALITY
         AS child_key(attribute_number, key_position) ON true
    JOIN LATERAL unnest(constraint_row.confkey) WITH ORDINALITY
         AS parent_key(attribute_number, key_position)
         ON parent_key.key_position = child_key.key_position
    JOIN pg_attribute AS child_column
         ON child_column.attrelid = child.oid
        AND child_column.attnum = child_key.attribute_number
    JOIN pg_attribute AS parent_column
         ON parent_column.attrelid = parent.oid
        AND parent_column.attnum = parent_key.attribute_number
    WHERE constraint_row.contype = 'f'
      AND parent_ns.nspname = 'public'
      AND child_ns.nspname = 'public'
      AND parent.relname = 'users'
      AND parent_column.attname = 'id'
    ORDER BY child_ns.nspname, child.relname, child_column.attname
    """
)


def _utc_now_naive() -> datetime:
    # Our columns are "timestamp without time zone", so store UTC without tzinfo.
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _find_supabase_user_by_email(email: str):
    page = 1
    while True:
        users = supabase_admin.auth.admin.list_users(page=page, per_page=1000)
        for user in users:
            if (user.email or "").lower() == email:
                return user
        if len(users) < 1000:
            return None
        page += 1


def _create_supabase_user(payload: SignUpRequest, email: str):
    # A fresh public client avoids retaining a sign-up session in a process-wide
    # client if the Supabase project is misconfigured to auto-confirm emails.
    public_auth = create_client(settings.supabase_url, settings.supabase_anon_key).auth
    return public_auth.sign_up(
        {
            "email": email,
            "password": payload.password,
            "options": {
                "email_redirect_to": settings.auth_email_redirect_url,
                "data": {
                    "full_name": payload.full_name.strip(),
                    "phone_number": payload.phone_number,
                    "business_name": (payload.business_name or "").strip() or None,
                    "industry": payload.industry,
                    "business_size": payload.business_size,
                    "country": payload.country,
                    "currency": payload.currency,
                    "timezone": payload.timezone,
                },
            },
        }
    )


def _signup_failure(exc: Exception) -> HTTPException:
    """Turn a Supabase sign-up error into a clear message, and log the real cause.

    The full Supabase message goes to the server log (never to the browser), so
    configuration problems such as SMTP or password-policy mismatches are visible.
    """
    code = str(getattr(exc, "code", "") or "")
    message = str(getattr(exc, "message", "") or exc)
    status = getattr(exc, "status", None)
    logger.warning("Supabase sign-up failed: %s status=%s code=%s message=%s", type(exc).__name__, status, code, message)
    text = f"{code} {message}".lower()

    if "captcha" in text:
        logger.error("Supabase CAPTCHA protection is on, but BusinessIQ does not send CAPTCHA tokens: turn it off in Authentication → Attack Protection")
        return HTTPException(status_code=503, detail="Sign-up is not fully configured yet. Please try again later.")
    if "rate" in text and ("limit" in text or "exceeded" in text):
        return HTTPException(
            status_code=429,
            detail="Too many sign-up emails were sent recently. Please wait a few minutes and try again.",
        )
    if "sending" in text and "email" in text or "smtp" in text:
        logger.error("Supabase could not send the confirmation email: check Authentication → Emails → SMTP settings")
        return HTTPException(
            status_code=503,
            detail="We couldn't send the confirmation email right now. Please try again in a few minutes.",
        )
    if "weak_password" in text or "password" in text:
        return HTTPException(
            status_code=422,
            detail="Supabase rejected this password. Use at least 10 characters with upper-case and lower-case letters and a number.",
        )
    if "email_address_invalid" in text or "invalid" in text and "email" in text:
        return HTTPException(status_code=422, detail="This email address can't be used. Check it and try again.")
    if "signup" in text and "disabled" in text:
        return HTTPException(status_code=503, detail="New sign-ups are switched off at the moment.")
    if "redirect" in text:
        logger.error("AUTH_EMAIL_REDIRECT_URL is not in Supabase → Authentication → URL Configuration → Redirect URLs")
        return HTTPException(status_code=503, detail="Sign-up is not fully configured yet. Please try again later.")
    return HTTPException(
        status_code=400, detail="Could not create the account. Check your details and try again."
    )


def _resend_signup_confirmation(email: str):
    public_auth = create_client(settings.supabase_url, settings.supabase_anon_key).auth
    return public_auth.resend(
        {
            "type": "signup",
            "email": email,
            "options": {"email_redirect_to": settings.auth_email_redirect_url},
        }
    )


async def _create_owned_business(
    db: AsyncSession,
    user: User,
    owner_role: Role,
    *,
    name: str,
    industry: str | None,
    business_size: str | None,
    country: str | None,
    currency: str,
    timezone: str,
    source: str,
) -> Organization:
    """Business + owner membership + chart of accounts, in the caller's transaction."""
    org = Organization(
        name=name,
        industry=industry,
        business_size=business_size,
        country=country,
        currency=currency,
        currency_exponent=currency_exponent(currency),
        timezone=timezone,
        subscription_status="pending_verification",
        trial_ends_at=None,
    )
    db.add(org)
    await db.flush()
    membership = OrganizationUser(organization_id=org.id, user_id=user.id, is_owner=True)
    db.add(membership)
    db.add(UserRole(user_id=user.id, organization_id=org.id, role_id=owner_role.id))
    await db.flush()
    db.add(OrganizationMembershipEvent(
        organization_id=org.id,
        membership_id=membership.id,
        actor_user_id=user.id,
        event_type="created",
        new_role_id=owner_role.id,
    ))
    db.add(OrganizationAuditEvent(
        organization_id=org.id,
        actor_user_id=user.id,
        action="organization.created",
        target_type="organization",
        target_id=org.id,
        details={"source": source},
    ))
    await seed_default_chart_of_accounts(db, org.id, commit=False)
    return org


async def _start_owner_trials(db: AsyncSession, user: User, *, reason: str) -> None:
    """Start the trial clock on every business this user owns that has not started one."""
    owner_organization_ids = (
        await db.execute(
            select(OrganizationUser.organization_id)
            .where(
                OrganizationUser.user_id == user.id,
                OrganizationUser.is_owner.is_(True),
                OrganizationUser.revoked_at.is_(None),
            )
            .order_by(OrganizationUser.organization_id)
        )
    ).scalars().all()
    if not owner_organization_ids:
        return
    organizations = (
        await db.execute(
            select(Organization)
            .where(Organization.id.in_(owner_organization_ids))
            .order_by(Organization.id)
            .with_for_update()
        )
    ).scalars().all()
    now = _utc_now_naive()
    for organization in organizations:
        if organization.subscription_status in {"pending_verification", "trialing"} and organization.trial_ends_at is None:
            organization.subscription_status = "trialing"
            organization.trial_started_at = now
            organization.trial_ends_at = trial_expiry(now)
            db.add(
                OrganizationTrialDecision(
                    organization_id=organization.id,
                    decided_by_user_id=user.id,
                    decision="eligible",
                    decision_reason=reason,
                    abuse_signals=[],
                    decided_at=now,
                    trial_started_at=now,
                    trial_ends_at=organization.trial_ends_at,
                )
            )


def _setup_state(user: User) -> AccountSetupOut:
    phone_required = settings.require_phone_verification and not user.phone_verified
    return AccountSetupOut(
        ready=not phone_required,
        needs_onboarding=False,
        phone_number=user.phone_number or user.pending_phone_number,
        phone_verification_required=phone_required,
        mfa_enabled=user.mfa_enabled,
    )


async def _finish_without_phone(db: AsyncSession, user: User) -> None:
    """When SMS verification is switched off, the trial starts as soon as email is confirmed."""
    if settings.require_phone_verification:
        return
    await _start_owner_trials(db, user, reason="email_confirmed_owner")
    await db.commit()


# Append-only history (blocked from UPDATE/DELETE by database triggers). Rows here
# keep pointing at the old user record, which is then kept as an archived entry.
_HISTORY_TABLES = {"organization_audit_events", "organization_membership_events"}


async def _relink_user_id(db: AsyncSession, user: User, new_user_id: uuid.UUID) -> None:
    references = (await db.execute(_USER_ID_FOREIGN_KEYS)).all()
    preparer = db.get_bind().dialect.identifier_preparer

    old_user_id = user.id
    email = user.email
    phone_number = user.phone_number
    # Free the unique values (email, phone) before the replacement row takes them.
    user.email = f"relink-{old_user_id.hex}@invalid.businessiq.local"
    user.phone_number = None
    await db.flush()

    replacement = User(
        id=new_user_id,
        full_name=user.full_name,
        phone_number=phone_number,
        pending_phone_number=user.pending_phone_number,
        phone_verified_at=user.phone_verified_at,
        email=email,
        mfa_enabled=False,  # the new login has no authenticator enrolled yet
        created_at=user.created_at,
    )
    db.add(replacement)
    await db.flush()

    history_refs = 0
    for schema_name, table_name, column_name in references:
        table = f"{preparer.quote_schema(schema_name)}.{preparer.quote(table_name)}"
        column = preparer.quote(column_name)
        if table_name in _HISTORY_TABLES:
            history_refs += await db.scalar(
                text(f"SELECT count(*) FROM {table} WHERE {column} = :old_id"), {"old_id": old_user_id}
            ) or 0
            continue
        await db.execute(
            text(f"UPDATE {table} SET {column} = :new_id WHERE {column} = :old_id"),
            {"new_id": new_user_id, "old_id": old_user_id},
        )

    if history_refs:
        # Audit history must not be rewritten: keep the old record (email and phone
        # already freed above) so past events still show who did them.
        user.full_name = f"{user.full_name} (previous login)"[:200]
        user.pending_phone_number = None
        await db.flush()
    else:
        await db.delete(user)
        await db.flush()


@router.post("/signup", status_code=201, dependencies=[Depends(auth_rate_limit)])
async def signup(payload: SignUpRequest, db: AsyncSession = Depends(get_db)):
    email = payload.email.lower()

    # 1. Check OUR prerequisites first, so a failure here leaves no login behind.
    owner_role = await db.scalar(select(Role).where(Role.name == "owner"))
    if owner_role is None:
        logger.error("Role 'owner' is missing: run  python -m scripts.seed_roles")
        raise HTTPException(status_code=503, detail="Sign-up is temporarily unavailable")
    existing_user = await db.scalar(
        select(User).where(func.lower(User.email) == email).with_for_update()
    )
    try:
        existing_auth_user = await run_in_threadpool(_find_supabase_user_by_email, email)
    except Exception as exc:
        logger.warning("Could not check Supabase Auth during sign-up: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Sign-up is temporarily unavailable")

    if existing_auth_user is not None:
        if existing_auth_user.email_confirmed_at is None:
            try:
                await run_in_threadpool(_resend_signup_confirmation, email)
            except Exception as exc:
                logger.warning("Confirmation resend failed: %s", type(exc).__name__)
        return SIGNUP_MESSAGE

    if existing_user is not None:
        try:
            result = await run_in_threadpool(
                _create_supabase_user,
                payload,
                email,
            )
        except Exception as exc:
            raise _signup_failure(exc)
        if result.user is None:
            raise HTTPException(status_code=400, detail="Could not create the account.")
        if result.session is not None or result.user.email_confirmed_at is not None:
            if result.session is not None:
                try:
                    await run_in_threadpool(supabase_admin.auth.admin.delete_user, str(result.user.id))
                except Exception:
                    logger.exception("Could not remove a signup created while email confirmation was disabled")
            raise HTTPException(status_code=503, detail="Email confirmation must be enabled for account creation")
        return SIGNUP_MESSAGE

    # Signup must not issue an authenticated session until Supabase confirms email.
    try:
        result = await run_in_threadpool(
            _create_supabase_user,
            payload,
            email,
        )
    except Exception as exc:
        raise _signup_failure(exc)

    supa_user = result.user
    if supa_user is None:
        raise HTTPException(status_code=400, detail="Could not create the account.")
    if result.session is not None or supa_user.email_confirmed_at is not None:
        if result.session is not None:
            try:
                await run_in_threadpool(supabase_admin.auth.admin.delete_user, str(supa_user.id))
            except Exception:
                logger.exception("Could not remove a signup created while email confirmation was disabled")
        raise HTTPException(status_code=503, detail="Email confirmation must be enabled for account creation")
    supabase_user_id = uuid.UUID(supa_user.id)

    # 3. Create everything on our side in ONE transaction. The business itself is
    # normally created on the first screen after sign-in (with its own currency);
    # it is only created here when an older client still sends business_name.
    try:
        user = User(
            id=supabase_user_id,  # same ID as the Supabase login
            full_name=payload.full_name.strip(),
            pending_phone_number=payload.phone_number,
            email=email,
        )
        db.add(user)
        await db.flush()
        if payload.business_name:
            await _create_owned_business(
                db,
                user,
                owner_role,
                name=payload.business_name.strip(),
                industry=payload.industry,
                business_size=payload.business_size,
                country=payload.country,
                currency=payload.currency,
                timezone=payload.timezone,
                source="signup",
            )
        await db.commit()
    except Exception:
        await db.rollback()
        logger.exception("Sign-up database step failed; removing the Supabase login")
        try:
            await run_in_threadpool(supabase_admin.auth.admin.delete_user, str(supabase_user_id))
        except Exception:
            logger.exception("Could not remove orphan Supabase user %s", supabase_user_id)
        raise HTTPException(status_code=500, detail="Could not complete sign-up. Please try again.")

    return SIGNUP_MESSAGE


@router.post("/resend-confirmation", dependencies=[Depends(auth_rate_limit)])
async def resend_confirmation(payload: ResendConfirmationRequest):
    email = str(payload.email).lower()
    try:
        user = await run_in_threadpool(_find_supabase_user_by_email, email)
        if user is not None and user.email_confirmed_at is None:
            await run_in_threadpool(_resend_signup_confirmation, email)
    except Exception as exc:
        # Keep the response generic to avoid leaking whether an address has an account.
        logger.warning("Confirmation resend request failed: %s", type(exc).__name__)
    return SIGNUP_MESSAGE


@router.post("/complete-signup", response_model=AccountSetupOut)
async def complete_signup(
    payload: AuthPayload = Depends(get_auth_payload),
    db: AsyncSession = Depends(get_db),
):
    try:
        auth_response = await run_in_threadpool(
            supabase_admin.auth.admin.get_user_by_id,
            str(payload.user_id),
        )
    except Exception as exc:
        status = getattr(exc, "status", None)
        code = str(getattr(exc, "code", "") or "")
        message = str(getattr(exc, "message", "") or exc)[:200]
        logger.warning("Could not verify Supabase Auth during account setup: %s status=%s code=%s message=%s",
                       type(exc).__name__, status, code, message)
        if status == 404 or "not_found" in code or "not found" in message.lower():
            # The login in the browser belongs to an account that no longer exists.
            raise HTTPException(status_code=401, detail="Your session has ended. Please sign in again.")
        if status in (401, 403) or "api key" in message.lower():
            logger.error("Supabase rejected SUPABASE_SERVICE_ROLE_KEY: check it matches Project Settings → API Keys → Secret keys")
        raise HTTPException(status_code=503, detail="Account setup is temporarily unavailable")

    auth_user = auth_response.user
    if (
        auth_user is None
        or not auth_user.email
        or auth_user.email_confirmed_at is None
    ):
        raise HTTPException(status_code=403, detail="Account setup is not complete")
    if payload.email and payload.email.lower() != auth_user.email.lower():
        raise HTTPException(status_code=403, detail="Account setup is not complete")

    user = await db.scalar(select(User).where(User.id == payload.user_id))
    if user is not None:
        if user.email.lower() != auth_user.email.lower():
            raise HTTPException(status_code=403, detail="Account setup is not complete")
        await _finish_without_phone(db, user)
        return _setup_state(user)

    existing_user = await db.scalar(
        select(User)
        .where(func.lower(User.email) == auth_user.email.lower())
        .with_for_update()
    )
    if existing_user is None:
        # Signed in with Google (or another provider) for the first time: the app
        # asks for business details and calls /auth/onboard.
        return AccountSetupOut(ready=False, needs_onboarding=True)
    if existing_user.id == payload.user_id:
        await _finish_without_phone(db, existing_user)
        return _setup_state(existing_user)
    if existing_user.email.lower() != auth_user.email.lower():
        raise HTTPException(status_code=403, detail="Account setup is not complete")

    try:
        await _relink_user_id(db, existing_user, payload.user_id)
        await db.commit()
    except Exception:
        await db.rollback()
        logger.exception("Could not link the confirmed Supabase account to its BusinessIQ records")
        raise HTTPException(status_code=500, detail="Could not complete account setup. Please try again.")

    linked_user = await db.get(User, payload.user_id)
    if linked_user is None:
        raise HTTPException(status_code=500, detail="Could not complete account setup. Please try again.")
    await _finish_without_phone(db, linked_user)
    return _setup_state(linked_user)


@router.post("/onboard", response_model=AccountSetupOut, status_code=201, dependencies=[Depends(auth_rate_limit)])
async def onboard(
    body: OnboardRequest,
    payload: AuthPayload = Depends(get_auth_payload),
    db: AsyncSession = Depends(get_db),
):
    """Create the BusinessIQ account and first business for a confirmed OAuth sign-in."""
    try:
        auth_response = await run_in_threadpool(
            supabase_admin.auth.admin.get_user_by_id,
            str(payload.user_id),
        )
    except Exception as exc:
        logger.warning("Could not verify Supabase Auth during onboarding: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Account setup is temporarily unavailable")
    auth_user = auth_response.user
    if auth_user is None or not auth_user.email or auth_user.email_confirmed_at is None:
        raise HTTPException(status_code=403, detail="Confirm your email address first")
    email = auth_user.email.lower()

    if settings.require_phone_verification and not body.phone_number:
        raise HTTPException(status_code=422, detail="A phone number is required")

    existing = await db.scalar(select(User).where(User.id == payload.user_id))
    if existing is not None:
        # Already set up (a second press of Continue, or a page left open from an
        # earlier attempt): nothing to create, so carry on to the next step.
        if existing.email.lower() != email:
            raise HTTPException(status_code=403, detail="Account setup is not complete")
        await _finish_without_phone(db, existing)
        return _setup_state(existing)
    if await db.scalar(select(User).where(func.lower(User.email) == email)) is not None:
        # An email/password account already exists: completing sign-up links it instead.
        raise HTTPException(status_code=409, detail="An account with this email already exists. Sign in with your password.")

    owner_role = await db.scalar(select(Role).where(Role.name == "owner"))
    if owner_role is None:
        logger.error("Role 'owner' is missing: run  python -m scripts.seed_roles")
        raise HTTPException(status_code=503, detail="Sign-up is temporarily unavailable")

    try:
        user = User(
            id=payload.user_id,
            full_name=body.full_name.strip(),
            pending_phone_number=body.phone_number,
            email=email,
        )
        db.add(user)
        await db.flush()
        if body.business_name:
            await _create_owned_business(
                db,
                user,
                owner_role,
                name=body.business_name.strip(),
                industry=body.industry,
                business_size=body.business_size,
                country=body.country,
                currency=body.currency,
                timezone=body.timezone,
                source="oauth_onboarding",
            )
        if not settings.require_phone_verification:
            await _start_owner_trials(db, user, reason="email_confirmed_owner")
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail="This account or phone number is already in use")
    await db.refresh(user)
    return _setup_state(user)


@router.post("/mfa/sync", response_model=AccountSetupOut)
async def sync_mfa(
    payload: AuthPayload = Depends(get_auth_payload),
    db: AsyncSession = Depends(get_db),
):
    """Re-read the user's verified authenticator factors from Supabase.

    Call after enrolling or removing an authenticator app. Turning MFA ON needs
    no extra proof (it only makes the account stricter); turning it OFF requires
    a session that already passed the second factor.
    """
    user = await db.scalar(select(User).where(User.id == payload.user_id).with_for_update())
    if user is None:
        raise HTTPException(status_code=403, detail="Account setup is not complete")
    try:
        response = await run_in_threadpool(supabase_admin.auth.admin.get_user_by_id, str(payload.user_id))
    except Exception as exc:
        logger.warning("Could not read MFA factors: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Two-factor settings are temporarily unavailable")
    factors = getattr(response.user, "factors", None) or []
    has_verified = any(
        (getattr(f, "status", None) if not isinstance(f, dict) else f.get("status")) == "verified"
        for f in factors
    )
    if user.mfa_enabled and not has_verified and payload.aal != "aal2":
        raise HTTPException(status_code=401, detail="Two-factor verification required")
    user.mfa_enabled = has_verified
    await db.commit()
    return _setup_state(user)


@router.post("/phone-verification/complete")
async def complete_phone_verification(
    payload: PhoneVerificationRequest,
    auth_payload: AuthPayload = Depends(get_auth_payload),
    db: AsyncSession = Depends(get_db),
):
    user = await db.scalar(
        select(User).where(User.id == auth_payload.user_id).with_for_update()
    )
    if user is None:
        raise HTTPException(status_code=403, detail="Complete account setup before verifying your phone")

    try:
        auth_response = await run_in_threadpool(
            supabase_admin.auth.admin.get_user_by_id,
            str(auth_payload.user_id),
        )
    except Exception as exc:
        logger.warning("Could not verify Supabase phone status: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Phone verification is temporarily unavailable")

    auth_user = auth_response.user
    if (
        auth_user is None
        or auth_user.email_confirmed_at is None
        or (auth_user.email or "").lower() != user.email.lower()
        or auth_user.phone_confirmed_at is None
        or auth_user.phone != payload.phone_number
    ):
        raise HTTPException(status_code=403, detail="Verify this phone number before continuing")

    phone_claim = await db.scalar(
        select(PhoneTrialClaim)
        .where(PhoneTrialClaim.phone_number == payload.phone_number)
        .with_for_update()
    )
    user_claim = await db.scalar(
        select(PhoneTrialClaim)
        .where(PhoneTrialClaim.user_id == user.id)
        .with_for_update()
    )
    if phone_claim is not None and phone_claim.user_id != user.id:
        raise HTTPException(status_code=409, detail="This phone number has already been used to claim a trial")
    if user_claim is not None and user_claim.phone_number != payload.phone_number:
        raise HTTPException(status_code=409, detail="This account has already claimed a trial with another phone number")

    user.phone_number = payload.phone_number
    user.pending_phone_number = None
    user.phone_verified_at = user.phone_verified_at or _utc_now_naive()
    if phone_claim is None:
        db.add(PhoneTrialClaim(phone_number=payload.phone_number, user_id=user.id))

    await _start_owner_trials(db, user, reason="verified_phone_owner")

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        logger.info("Phone verification rejected because the phone is already assigned")
        raise HTTPException(status_code=409, detail="This phone number is already associated with another account") from exc

    return {"ready": True}


@router.get("/me", response_model=MeResponse)
async def me(ctx: OrgContext = Depends(get_org_context), db: AsyncSession = Depends(get_db)):
    """Who am I, and which business am I acting in?"""
    org = await db.get(Organization, ctx.organization_id)
    if org is None:
        raise HTTPException(status_code=404, detail="Business not found")
    return {"user": ctx.user, "organization": org, "is_owner": ctx.is_owner}


@router.get("/profile", response_model=UserOut)
async def get_profile(user: User = Depends(get_current_user)):
    """Return identity data without requiring a selected business context."""
    return user


@router.patch("/profile", response_model=UserOut)
async def update_profile(
    payload: UpdateUserRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if "full_name" in payload.model_fields_set and payload.full_name is not None:
        user.full_name = payload.full_name.strip()
    await db.commit()
    await db.refresh(user)
    return user


@router.patch("/me", response_model=MeResponse)
async def update_me(
    payload: UpdateUserRequest,
    ctx: OrgContext = Depends(get_org_context),
    db: AsyncSession = Depends(get_db),
):
    if "full_name" in payload.model_fields_set and payload.full_name is not None:
        ctx.user.full_name = payload.full_name.strip()
    await db.commit()
    await db.refresh(ctx.user)
    org = await db.get(Organization, ctx.organization_id)
    if org is None:
        raise HTTPException(status_code=404, detail="Business not found")
    return {"user": ctx.user, "organization": org, "is_owner": ctx.is_owner}
