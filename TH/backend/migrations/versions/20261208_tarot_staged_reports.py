"""Persist an immutable preview and its validated continuation on the draw."""

from alembic import op

revision = "20261208_tarot_staged_reports"
down_revision = "20261204_tarot_visit_total"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        ALTER TABLE tarot_draw_drafts
            ADD COLUMN staged_preview JSONB,
            ADD COLUMN staged_reading JSONB,
            ADD COLUMN staged_failed BOOLEAN NOT NULL DEFAULT FALSE,
            ADD CONSTRAINT tarot_staged_reading_has_preview CHECK (
                staged_reading IS NULL OR staged_preview IS NOT NULL
            )
    """)
    op.execute("""
        CREATE INDEX tarot_staged_pending ON tarot_draw_drafts (updated_at, report_id)
        WHERE staged_preview IS NOT NULL AND staged_reading IS NULL AND NOT staged_failed
    """)
    op.execute("""
        ALTER TABLE tarot_receipts ADD COLUMN staged_draft_hash TEXT REFERENCES tarot_draw_drafts(draft_hash)
    """)


def downgrade():
    op.execute("ALTER TABLE tarot_receipts DROP COLUMN staged_draft_hash")
    op.execute("DROP INDEX tarot_staged_pending")
    op.execute("""
        ALTER TABLE tarot_draw_drafts
            DROP CONSTRAINT tarot_staged_reading_has_preview,
            DROP COLUMN staged_failed,
            DROP COLUMN staged_reading,
            DROP COLUMN staged_preview
    """)
