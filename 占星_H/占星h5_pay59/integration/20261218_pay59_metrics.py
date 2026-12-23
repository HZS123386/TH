"""Record submission retries and advertising data provenance."""
from alembic import op

revision = "20261218_pay59_metrics"
down_revision = "20261218_pay59_monitor"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""ALTER TABLE h5_request_failures
        ADD COLUMN retry_key text, ADD COLUMN attempts integer NOT NULL DEFAULT 1""")
    op.execute("""CREATE UNIQUE INDEX pay59_failure_key ON h5_request_failures(retry_key)
                  WHERE retry_key IS NOT NULL""")
    op.execute("""ALTER TABLE pay59_media_daily ADD COLUMN provider text NOT NULL DEFAULT 'manual'""")
    op.execute("""CREATE TABLE pay59_media_history(
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        day date NOT NULL, source text NOT NULL, campaign text NOT NULL,
        changed_at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL,
        before_values jsonb, after_values jsonb NOT NULL)""")
    op.execute("CREATE INDEX pay59_media_history_day ON pay59_media_history(day,source,campaign)")
    op.execute("""CREATE TABLE pay59_meta_status(
        id int PRIMARY KEY CHECK(id=1), attempted_at timestamptz, succeeded_at timestamptz,
        message text NOT NULL, updated int NOT NULL DEFAULT 0, skipped int NOT NULL DEFAULT 0)""")


def downgrade():
    op.execute("DROP TABLE pay59_meta_status, pay59_media_history")
    op.execute("ALTER TABLE pay59_media_daily DROP COLUMN provider")
    op.execute("ALTER TABLE h5_request_failures DROP COLUMN retry_key, DROP COLUMN attempts")
