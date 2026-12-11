"""Keep a confirmed draw while position analysis continues."""

from alembic import op

revision = "20261209_tarot_draw_before_plan"
down_revision = "20261208_tarot_frozen_reading"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        ALTER TABLE tarot_draw_drafts
        DROP CONSTRAINT tarot_draw_draft_report_plan,
        ADD CONSTRAINT tarot_draw_draft_report_plan CHECK (
            (report_id IS NULL AND reading_question IS NULL AND question_plan IS NULL AND drawn_cards IS NULL)
            OR (report_id IS NOT NULL AND reading_question IS NOT NULL)
        )
    """)


def downgrade():
    # PostgreSQL rejects rollback while a confirmed draw still awaits its plan.
    op.execute("""
        ALTER TABLE tarot_draw_drafts
        DROP CONSTRAINT tarot_draw_draft_report_plan,
        ADD CONSTRAINT tarot_draw_draft_report_plan CHECK (
            (report_id IS NULL AND reading_question IS NULL AND question_plan IS NULL AND drawn_cards IS NULL)
            OR (report_id IS NOT NULL AND reading_question IS NOT NULL AND question_plan IS NOT NULL)
        )
    """)
