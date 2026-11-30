import time
import os
import uuid
from urllib.parse import urlparse

from sqlalchemy import event, exc
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.config import settings

# Supabase's *transaction* pooler (port 6543) hands each statement to whichever
# server connection is free, so prepared statements must not be reused there.
# The *session* pooler (port 5432) and direct connections keep one server
# connection per client connection, so statement caching is safe and saves a
# network round trip on every query, which matters a lot when the database is
# in a far-away region.
_port = urlparse(settings.database_url.replace("+asyncpg", "")).port
TRANSACTION_POOLER = _port == 6543

if TRANSACTION_POOLER:
    _connect_args = {
        "statement_cache_size": 0,
        "prepared_statement_cache_size": 0,
        "prepared_statement_name_func": lambda: f"__asyncpg_{uuid.uuid4()}__",
    }
else:
    _connect_args = {"statement_cache_size": 200}

# Connections per worker process. Each worker keeps its own pool, so the database sees
# up to workers x (POOL_SIZE + MAX_OVERFLOW). Supabase's pooler allows far more clients
# than that, but its free database has a small direct-connection limit, hence modest numbers.
POOL_SIZE = int(os.environ.get("DB_POOL_SIZE", "10"))
MAX_OVERFLOW = int(os.environ.get("DB_MAX_OVERFLOW", "5"))
POOL_CAPACITY = POOL_SIZE + MAX_OVERFLOW

engine = create_async_engine(
    settings.database_url,
    # Liveness is checked only for connections that sat idle (see below), so busy
    # connections don't pay an extra round trip on every request.
    pool_pre_ping=False,
    # Opening a connection costs ~25 round trips (TLS, auth, type lookup), so keep
    # connections for a long time rather than reconnecting every few minutes.
    pool_recycle=1800,
    pool_size=POOL_SIZE,
    max_overflow=MAX_OVERFLOW,
    pool_timeout=30,
    connect_args=_connect_args,
)
AsyncSessionLocal = async_sessionmaker(engine, expire_on_commit=False)

IDLE_CHECK_SECONDS = 60


@event.listens_for(engine.sync_engine.pool, "checkin")
def _remember_checkin(dbapi_connection, connection_record):
    connection_record.info["checked_in_at"] = time.monotonic()


@event.listens_for(engine.sync_engine.pool, "checkout")
def _check_idle_connection(dbapi_connection, connection_record, connection_proxy):
    """A connection idle for a while may have been closed by the pooler or a
    firewall: ping it, and if it's dead let the pool open a fresh one."""
    idle_since = connection_record.info.get("checked_in_at")
    if idle_since is None or time.monotonic() - idle_since < IDLE_CHECK_SECONDS:
        return
    try:
        dbapi_connection.ping()
    except Exception as error:
        raise exc.DisconnectionError() from error


class Base(DeclarativeBase):
    pass


async def get_db():
    async with AsyncSessionLocal() as session:
        yield session
