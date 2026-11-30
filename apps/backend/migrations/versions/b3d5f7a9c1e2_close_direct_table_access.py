"""Close direct table access from the browser.

Supabase publishes every table in the public schema through its own web API, and by
default the browser roles (anon, authenticated) may read and write them. Row security
already stops anyone reaching another business, but inside their own business a staff
member could edit the books directly and skip the role checks the API enforces.

BusinessIQ's web app never reads or writes tables directly: it signs in with Supabase
and does everything else through the API, which connects as the database owner and is
not affected. So the browser roles lose every table privilege here, now and for tables
added later. Row security and its policies stay as a second line of defence.

Revision ID: b3d5f7a9c1e2
Revises: a9c4e1f7d2b8
"""
from alembic import op

revision = "b3d5f7a9c1e2"
down_revision = "a9c4e1f7d2b8"
branch_labels = None
depends_on = None

ROLES_EXIST = "SELECT count(*) = 2 FROM pg_roles WHERE rolname IN ('anon', 'authenticated')"


def upgrade() -> None:
    op.execute(f"""
        DO $$
        BEGIN
          IF ({ROLES_EXIST}) THEN
            REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
            REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
            ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
            ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
          END IF;
        END $$;
    """)


def downgrade() -> None:
    op.execute(f"""
        DO $$
        BEGIN
          IF ({ROLES_EXIST}) THEN
            GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;
            GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;
            ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
            ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
          END IF;
        END $$;
    """)
