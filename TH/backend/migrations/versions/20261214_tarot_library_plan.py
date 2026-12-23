"""Pin library releases on drafts and keep selection provenance outside the public report."""

from alembic import op

revision = "20261214_tarot_library_plan"
down_revision = "20261214_mira_chat"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("ALTER TABLE tarot_draw_drafts ADD COLUMN library_meta JSONB")
    op.execute("ALTER TABLE tarot_report_previews ADD COLUMN library_meta JSONB")


def downgrade():
    op.execute("""
        LOCK TABLE tarot_draw_drafts, tarot_report_previews IN ACCESS EXCLUSIVE MODE;
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM tarot_draw_drafts WHERE library_meta IS NOT NULL)
               OR EXISTS (SELECT 1 FROM tarot_report_previews WHERE library_meta IS NOT NULL) THEN
                RAISE EXCEPTION 'Cannot downgrade while saved library selections exist';
            END IF;
        END $$;
    """)
    op.execute("ALTER TABLE tarot_report_previews DROP COLUMN library_meta")
    op.execute("ALTER TABLE tarot_draw_drafts DROP COLUMN library_meta")
