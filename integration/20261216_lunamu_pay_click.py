"""Keep the first payment intent per ZX report independently of wallet preparation."""
from alembic import op

revision = "20261216_lunamu_pay_click"
down_revision = "20261202_lunamu_click"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE lunamu_payment_clicks(
            report_id TEXT PRIMARY KEY REFERENCES life_reports(id) ON DELETE CASCADE,
            visit_id TEXT NOT NULL,
            clicked_at DOUBLE PRECISION NOT NULL
        )
    """)
    op.execute("CREATE INDEX lunamu_clicks_by_visit ON lunamu_payment_clicks(visit_id)")
    op.execute("CREATE INDEX lunamu_clicks_by_time ON lunamu_payment_clicks(clicked_at)")
    # Older events only identify a visit. Never credit every report in a multi-report visit.
    op.execute("""
        WITH links AS (
            SELECT visit_id,report_id FROM landing_visit_reports
            UNION
            SELECT landing_visit_id,report_id FROM life_card_payments WHERE landing_visit_id IS NOT NULL
        ), unique_report AS (
            SELECT l.visit_id,min(l.report_id) report_id
            FROM links l JOIN landing_visits v ON v.id=l.visit_id
            JOIN life_reports r ON r.id=l.report_id AND r.owner=v.owner
            WHERE jsonb_typeof(r.input::jsonb->'lunamu')='object'
            GROUP BY l.visit_id HAVING count(*)=1
        )
        INSERT INTO lunamu_payment_clicks(report_id,visit_id,clicked_at)
        SELECT DISTINCT ON (u.report_id) u.report_id,u.visit_id,
               greatest(v.visited_at,least(a.occurred_at,a.received_at))
        FROM unique_report u JOIN landing_visit_activity a ON a.visit_id=u.visit_id
        JOIN landing_visits v ON v.id=u.visit_id
        WHERE a.kind='action' AND a.page='preview_report' AND a.action='open_payment'
        ORDER BY u.report_id,3,u.visit_id
    """)


def downgrade():
    op.drop_table("lunamu_payment_clicks")
