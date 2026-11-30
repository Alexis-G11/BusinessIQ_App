"""Record what goes wrong for customers, so the BusinessIQ owner sees it without a phone call.

What is stored: where it happened (route or screen), what kind of failure, a short
message with personal and financial details removed, which business, and how often
that day. Never form contents, amounts, names, emails, phone numbers or tokens.
Recording must never break the request that failed, so every error here is swallowed.
"""
import hashlib
import logging
import re
import uuid
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

logger = logging.getLogger(__name__)

_UUID = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_TOKEN = re.compile(r"\b(eyJ[\w-]+\.[\w-]+\.[\w-]+|sk[-_][\w-]{8,}|AIza[\w-]{20,}|Bearer\s+\S+)", re.I)
_URL_SECRET = re.compile(r"(://[^:/\s]+:)[^@\s]+@")
_NUMBER = re.compile(r"\d[\d,.\s]{2,}\d|\d{3,}")
_QUOTED = re.compile(r"'[^']*'|\"[^\"]*\"")


def scrub(text: str, limit: int = 300) -> str:
    """Remove anything personal or financial from an error message."""
    text = str(text or "")
    # Database errors append the SQL and its values: drop them entirely.
    for marker in ("[SQL:", "[parameters:", "DETAIL:", "\n"):
        if marker in text:
            text = text.split(marker, 1)[0]
    text = _URL_SECRET.sub(r"\1***@", text)
    text = _TOKEN.sub("<token>", text)
    text = _EMAIL.sub("<email>", text)
    text = _UUID.sub("<id>", text)
    text = _QUOTED.sub("'…'", text)
    text = _NUMBER.sub("<n>", text)
    return " ".join(text.split())[:limit] or "(no message)"


def scrub_where(path: str) -> str:
    path = (path or "").split("?", 1)[0]
    return _NUMBER.sub("<n>", _UUID.sub("<id>", path))[:200] or "/"


def _day_key(source: str, org: uuid.UUID | None, where: str, kind: str, message: str) -> str:
    day = datetime.utcnow().date().isoformat()
    return hashlib.sha256(f"{day}|{source}|{org}|{where}|{kind}|{message}".encode()).hexdigest()


async def record_problem(
    source: str,
    where: str,
    kind: str,
    message: str,
    organization_id: uuid.UUID | str | None = None,
    user_id: uuid.UUID | None = None,
    count: int = 1,
) -> None:
    """Add one occurrence (or `count`) of a problem. Never raises."""
    from app.database import AsyncSessionLocal
    from app.models.monitor import AppProblem
    from app.models.organization import Organization
    from app.models.user import User

    try:
        where, kind, message = scrub_where(where), scrub(kind, 100), scrub(message)
        org = None
        if organization_id:
            try:
                org = uuid.UUID(str(organization_id))
            except ValueError:
                org = None
        now = datetime.utcnow()
        async with AsyncSessionLocal() as db:
            if org is not None and await db.scalar(select(Organization.id).where(Organization.id == org)) is None:
                org = None
            if user_id is not None and await db.scalar(select(User.id).where(User.id == user_id)) is None:
                user_id = None
            stmt = insert(AppProblem).values(
                id=uuid.uuid4(), source=source, organization_id=org, user_id=user_id, where=where, kind=kind,
                message=message, count=max(1, min(int(count), 1000)), day_key=_day_key(source, org, where, kind, message),
                first_seen_at=now, last_seen_at=now,
            )
            stmt = stmt.on_conflict_do_update(
                index_elements=["day_key"],
                set_={"count": AppProblem.count + stmt.excluded.count, "last_seen_at": now},
            )
            await db.execute(stmt)
            await db.commit()
    except Exception:  # noqa: BLE001 - recording must never break anything
        logger.warning("Could not record a problem report", exc_info=True)
