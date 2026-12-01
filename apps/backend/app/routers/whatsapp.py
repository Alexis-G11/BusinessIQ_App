"""WhatsApp bookkeeping endpoints.

- GET/POST /api/v1/whatsapp/webhook: Meta's verification handshake and incoming messages
  (signed with the app secret; answered at once, processed in the background).
- /api/v1/whatsapp/status and /link: the app's Settings → WhatsApp page.
"""
import logging
from datetime import datetime
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import AsyncSessionLocal, get_db
from app.models.whatsapp import WhatsAppLink
from app.permissions import OrgContext, get_org_context
from app.plans import features_for, upgrade_error
from app.services import whatsapp as wa

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/whatsapp", tags=["whatsapp"])


def _business_digits() -> str:
    return wa.digits(settings.whatsapp_business_number)


class LinkOut(BaseModel):
    phone: str | None
    connected_at: datetime | None
    last_message_at: datetime | None


class StatusOut(BaseModel):
    enabled: bool
    included_in_plan: bool
    business_number: str | None
    link: LinkOut | None


class CodeOut(BaseModel):
    code: str
    expires_at: datetime
    business_number: str | None
    whatsapp_url: str | None


@router.get("/status", response_model=StatusOut)
async def status(ctx: OrgContext = Depends(get_org_context), db: AsyncSession = Depends(get_db)):
    link = await db.scalar(select(WhatsAppLink).where(
        WhatsAppLink.organization_id == ctx.organization_id, WhatsAppLink.user_id == ctx.user.id,
        WhatsAppLink.verified_at.is_not(None)))
    return StatusOut(
        enabled=settings.whatsapp_enabled and settings.ai_backend == "gemini",
        included_in_plan=wa.FEATURE in features_for(ctx.subscription_status, ctx.plan),
        business_number=settings.whatsapp_business_number or None,
        link=LinkOut(phone=wa.mask(link.phone), connected_at=link.verified_at, last_message_at=link.last_message_at) if link else None,
    )


@router.post("/link", response_model=CodeOut)
async def start_link(ctx: OrgContext = Depends(get_org_context), db: AsyncSession = Depends(get_db)):
    """A one-time code to send from the member's phone ("LINK 123456")."""
    if not settings.whatsapp_enabled:
        raise HTTPException(status_code=503, detail="WhatsApp bookkeeping is coming soon.")
    if wa.FEATURE not in features_for(ctx.subscription_status, ctx.plan):
        raise upgrade_error(wa.FEATURE)
    code, expires = await wa.new_link_code(db, ctx)
    number = _business_digits()
    return CodeOut(
        code=code,
        expires_at=expires,
        business_number=settings.whatsapp_business_number or None,
        whatsapp_url=f"https://wa.me/{number}?text={quote(f'LINK {code}')}" if number else None,
    )


@router.delete("/link", status_code=204)
async def unlink(ctx: OrgContext = Depends(get_org_context), db: AsyncSession = Depends(get_db)):
    link = await db.scalar(select(WhatsAppLink).where(
        WhatsAppLink.organization_id == ctx.organization_id, WhatsAppLink.user_id == ctx.user.id))
    if link is not None:
        await db.delete(link)
        await db.commit()
    return Response(status_code=204)


# ---------------------------------------------------------------- Meta webhook

@router.get("/webhook")
async def verify_webhook(
    mode: str = Query(default="", alias="hub.mode"),
    token: str = Query(default="", alias="hub.verify_token"),
    challenge: str = Query(default="", alias="hub.challenge"),
):
    """Meta calls this once when the webhook is saved in the Meta app settings."""
    if mode == "subscribe" and settings.whatsapp_verify_token and token == settings.whatsapp_verify_token:
        return Response(content=challenge, media_type="text/plain")
    raise HTTPException(status_code=403, detail="Verification failed")


async def _process(phone: str, message: dict) -> None:
    async with AsyncSessionLocal() as db:
        try:
            reply = await wa.handle_message(db, phone, message)
        except Exception:
            logger.exception("WhatsApp message failed")
            await db.rollback()
            reply = "Something went wrong on our side. Nothing was saved. Please try again in a minute."
    if reply:
        await wa.send_text(phone, reply)


@router.post("/webhook")
async def receive(request: Request, background: BackgroundTasks):
    if not settings.whatsapp_enabled:
        return Response(status_code=200)
    raw = await request.body()
    if not wa.valid_signature(raw, request.headers.get("X-Hub-Signature-256")):
        raise HTTPException(status_code=401, detail="Bad signature")
    try:
        payload = await request.json()
    except ValueError:
        return Response(status_code=200)
    for entry in payload.get("entry") or []:
        for change in entry.get("changes") or []:
            value = change.get("value") or {}
            if str((value.get("metadata") or {}).get("phone_number_id") or "") not in ("", str(settings.whatsapp_phone_number_id)):
                continue
            for message in value.get("messages") or []:
                phone = wa.digits(str(message.get("from") or ""))
                if phone:
                    background.add_task(_process, phone, message)
    # Answer at once: Meta retries slow webhooks, and the reply goes out separately.
    return Response(status_code=200)
