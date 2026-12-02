"""Send an email over HTTPS (Brevo or Resend). Render's free plan blocks the normal email ports."""
from __future__ import annotations

import logging

import httpx

from app.config import settings

log = logging.getLogger(__name__)


class EmailError(Exception):
    pass


async def send_email(to: list[str], subject: str, html: str, text: str) -> None:
    if not settings.email_enabled:
        raise EmailError("Email is not set up yet (EMAIL_API_KEY and EMAIL_FROM in Render).")
    to = [t for t in dict.fromkeys(e.strip() for e in to) if t]
    if not to:
        raise EmailError("No email address to send to.")
    if settings.email_provider == "resend":
        url = "https://api.resend.com/emails"
        headers = {"Authorization": f"Bearer {settings.email_api_key}"}
        body = {"from": f"{settings.email_from_name} <{settings.email_from}>", "to": to,
                "subject": subject, "html": html, "text": text}
    else:
        url = "https://api.brevo.com/v3/smtp/email"
        headers = {"api-key": settings.email_api_key or "", "accept": "application/json"}
        body = {"sender": {"name": settings.email_from_name, "email": settings.email_from},
                "to": [{"email": t} for t in to], "subject": subject, "htmlContent": html, "textContent": text}
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            r = await client.post(url, json=body, headers=headers)
    except httpx.HTTPError as exc:
        raise EmailError("The email service could not be reached. Try again in a minute.") from exc
    if r.status_code >= 300:
        log.warning("email send failed: %s %s", r.status_code, r.text[:300])
        raise EmailError(f"The email service refused the message ({r.status_code}). Check the key and sender in Render.")
