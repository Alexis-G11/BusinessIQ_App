from logging.config import fileConfig

from sqlalchemy import engine_from_config
from sqlalchemy import pool
from sqlalchemy.engine import make_url

from alembic import context

from app.models import Base
from app.config import settings

# this is the Alembic Config object, which provides
# access to the values within the .ini file in use.
config = context.config

# Interpret the config file for Python logging.
# This line sets up loggers basically.
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# add your model's MetaData object here
# for 'autogenerate' support
target_metadata = Base.metadata

# other values from the config, defined by the needs of env.py,
# can be acquired:
# my_important_option = config.get_main_option("my_important_option")
# ... etc.


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode.

    This configures the context with just a URL
    and not an Engine, though an Engine is acceptable
    here as well.  By skipping the Engine creation
    we don't even need a DBAPI to be available.

    Calls to context.execute() here emit the given string to the
    script output.

    """
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def _candidate_urls():
    """Where to run migrations, in order of preference.

    1. DIRECT_URL (Supabase's direct host). It is IPv6-only, so hosts without IPv6
       (Render, many others) cannot reach it.
    2. The pooler from DATABASE_URL in session mode (port 5432): IPv4, and safe for
       schema changes.
    3. The pooler exactly as the app uses it (transaction mode, port 6543).
    """
    seen = []

    def add(url):
        url = make_url(url)
        if url.drivername in {"postgres", "postgresql", "postgresql+asyncpg"}:
            url = url.set(drivername="postgresql+psycopg2")
        key = url.render_as_string(hide_password=False)
        if key not in [k for k, _ in seen]:
            seen.append((key, url))

    add(settings.direct_url)
    app_url = make_url(settings.database_url)
    if app_url.port == 6543:
        add(app_url.set(port=5432))
    add(app_url)
    return [u for _, u in seen]


def run_migrations_online() -> None:
    """Run migrations in 'online' mode, on the first database address that answers."""
    from sqlalchemy import create_engine
    from sqlalchemy.exc import OperationalError

    last_error = None
    for url in _candidate_urls():
        connectable = create_engine(url, poolclass=pool.NullPool, connect_args={"connect_timeout": 10})
        try:
            connection = connectable.connect()
        except OperationalError as exc:
            # Say which host failed, never the password.
            print(f"Migrations: cannot reach {url.host}:{url.port} ({(str(exc.orig).strip().splitlines() or ["connection failed"])[0]}); trying the next address")
            last_error = exc
            continue
        print(f"Migrations: using {url.host}:{url.port}")
        with connection:
            context.configure(connection=connection, target_metadata=target_metadata)
            with context.begin_transaction():
                context.run_migrations()
        return
    raise last_error


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()