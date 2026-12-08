"""Identify each report button within the existing activity stream."""

from alembic import op

revision = "20261204_report_button_clicks"
down_revision = "20261204_tarot_visit_total"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("ALTER TABLE landing_visit_activity ADD COLUMN button_id TEXT")
    op.execute("""
        CREATE INDEX landing_activity_button_time ON landing_visit_activity(LEAST(occurred_at, received_at), button_id)
        WHERE button_id IS NOT NULL AND kind='action'
    """)


def downgrade():
    op.execute("DROP INDEX landing_activity_button_time")
    op.execute("ALTER TABLE landing_visit_activity DROP COLUMN button_id")
