"""Seed the displayed Tarot visit total."""

from alembic import op

revision = "20261204_tarot_visit_total"
down_revision = "20261203_tarot_position_plans"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE tarot_visit_total (
            singleton BOOLEAN PRIMARY KEY CHECK (singleton),
            total BIGINT NOT NULL CHECK (total >= 0)
        )
    """)
    op.execute("INSERT INTO tarot_visit_total (singleton, total) VALUES (TRUE, 198806)")


def downgrade():
    op.execute("DROP TABLE tarot_visit_total")
