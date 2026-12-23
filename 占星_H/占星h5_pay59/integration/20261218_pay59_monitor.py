"""Pay59 campaign metadata, daily advertising figures and private operators."""
from alembic import op

revision = "20261218_pay59_monitor"
down_revision = "20261217_studio_threads"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("ALTER TABLE landing_visits ADD COLUMN traffic JSONB NOT NULL DEFAULT '{}'::jsonb")
    op.execute("CREATE INDEX pay59_campaign_visits ON landing_visits(source, campaign, visited_at)")
    op.execute("""
        CREATE TABLE pay59_media_daily (
            day date NOT NULL, source text NOT NULL, campaign text NOT NULL,
            impressions bigint NOT NULL CHECK (impressions >= 0),
            clicks bigint NOT NULL CHECK (clicks >= 0),
            spend_minor bigint NOT NULL CHECK (spend_minor >= 0),
            updated_at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL,
            PRIMARY KEY(day, source, campaign)
        )
    """)
    op.execute("""
        CREATE TABLE pay59_operators (
            username text PRIMARY KEY, password_hash text NOT NULL,
            updated_at timestamptz NOT NULL DEFAULT now()
        )
    """)


def downgrade():
    op.execute("DROP TABLE pay59_operators, pay59_media_daily")
    op.execute("DROP INDEX pay59_campaign_visits")
    op.execute("ALTER TABLE landing_visits DROP COLUMN traffic")
