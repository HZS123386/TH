"""Keep the historical draw identity across upgrades and rollbacks."""

from alembic import op

revision = "20261210_tarot_locked_draw"
down_revision = "20261209_tarot_draw_before_plan"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        ALTER TABLE tarot_draw_drafts ADD COLUMN IF NOT EXISTS locked_draw JSONB;
        CREATE INDEX IF NOT EXISTS ix_tarot_locked_draw_due ON tarot_draw_drafts (updated_at)
            WHERE locked_draw IS NOT NULL AND (drawn_cards IS NULL OR question_plan IS NULL);
    """)


def downgrade():
    op.execute("DROP INDEX IF EXISTS ix_tarot_locked_draw_due")
