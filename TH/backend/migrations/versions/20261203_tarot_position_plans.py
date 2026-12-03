"""Keep the question and ordered position plan used to draw each report."""

from alembic import op

revision = "20261203_tarot_position_plans"
down_revision = "20261203_tarot_draw_drafts"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        ALTER TABLE tarot_draw_drafts
        ADD COLUMN report_id VARCHAR(48) UNIQUE,
        ADD COLUMN reading_question VARCHAR(180),
        ADD COLUMN question_plan JSONB,
        ADD COLUMN drawn_cards JSONB,
        ADD CONSTRAINT tarot_draw_draft_report_plan CHECK (
            (report_id IS NULL AND reading_question IS NULL AND question_plan IS NULL AND drawn_cards IS NULL)
            OR (report_id IS NOT NULL AND reading_question IS NOT NULL AND question_plan IS NOT NULL)
        )
    """)


def downgrade():
    op.execute("""
        ALTER TABLE tarot_draw_drafts
        DROP CONSTRAINT tarot_draw_draft_report_plan,
        DROP COLUMN drawn_cards,
        DROP COLUMN question_plan,
        DROP COLUMN reading_question,
        DROP COLUMN report_id
    """)
