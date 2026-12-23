"""Bind new full-report impressions to their report without rewriting old activity."""
from alembic import op

revision = "20261217_lunamu_event_report"
down_revision = "20261216_lunamu_pay_click"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("ALTER TABLE landing_visit_activity ADD COLUMN report_id TEXT REFERENCES life_reports(id) ON DELETE SET NULL")
    op.execute("CREATE INDEX landing_activity_by_report ON landing_visit_activity(report_id) WHERE report_id IS NOT NULL")


def downgrade():
    op.execute("ALTER TABLE landing_visit_activity DROP COLUMN report_id")
