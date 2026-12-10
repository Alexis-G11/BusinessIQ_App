"""Text messages over HTTPS (Render's free plan blocks other ports).

Providers: Africa's Talking (Rwanda and much of Africa) or Twilio (worldwide). Set in Render:
SMS_PROVIDER=africastalking|twilio, SMS_API_KEY, SMS_USERNAME (Africa's Talking username, or the Twilio
Account SID), and optionally SMS_FROM (a sender ID or Twilio number). Without them, SMS is skipped.
"""
from __future__ import annotations

import re

import httpx

from app.config import settings


class SmsError(RuntimeError):
    pass


def sms_ready() -> bool:
    return bool(settings.sms_provider and settings.sms_api_key and settings.sms_username)


def clean_phone(raw: str | None) -> str | None:
    """+250788123456 style, or None when it can't be a phone number."""
    if not raw:
        return None
    digits = re.sub(r"[^\d+]", "", raw.strip())
    if digits.startswith("00"):
        digits = "+" + digits[2:]
    if not digits.startswith("+"):
        digits = "+" + digits.lstrip("0") if len(digits) > 10 else None
    return digits if digits and 9 <= len(digits) - 1 <= 15 else None


async def send_sms(to: list[str], message: str) -> None:
    numbers = [n for n in (clean_phone(x) for x in to) if n]
    if not numbers:
        raise SmsError("No phone number to send to.")
    if not sms_ready():
        raise SmsError("SMS is not set up yet.")
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            if settings.sms_provider == "twilio":
                for n in numbers:
                    data = {"To": n, "From": settings.sms_from or "", "Body": message}
                    r = await client.post(
                        f"https://api.twilio.com/2010-04-01/Accounts/{settings.sms_username}/Messages.json",
                        data=data, auth=(settings.sms_username or "", settings.sms_api_key or ""))
                    if r.status_code >= 300:
                        raise SmsError(f"Twilio refused the message ({r.status_code}).")
            else:
                data = {"username": settings.sms_username, "to": ",".join(numbers), "message": message}
                if settings.sms_from:
                    data["from"] = settings.sms_from
                r = await client.post("https://api.africastalking.com/version1/messaging", data=data,
                                      headers={"apiKey": settings.sms_api_key or "", "Accept": "application/json"})
                if r.status_code >= 300:
                    raise SmsError(f"Africa's Talking refused the message ({r.status_code}).")
    except httpx.HTTPError as exc:
        raise SmsError("Could not reach the SMS service.") from exc
