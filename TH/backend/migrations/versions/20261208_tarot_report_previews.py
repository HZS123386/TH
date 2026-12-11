"""Keep validated public previews across backend restarts."""

from alembic import op

revision = "20261208_tarot_report_previews"
down_revision = "20261208_tarot_journeys"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE IF NOT EXISTS tarot_report_previews (
            report_id TEXT NOT NULL,
            input_hash TEXT NOT NULL,
            payload JSONB NOT NULL,
            PRIMARY KEY (report_id, input_hash)
        )
    """)


def downgrade():
    # Retain generated previews when rolling back application code.
    pass
