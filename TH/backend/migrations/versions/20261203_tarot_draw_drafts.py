"""Save the Tarot question and selected spread before the card draw."""

from alembic import op

revision = "20261203_tarot_draw_drafts"
down_revision = "20261202_tarot_checkout"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE tarot_draw_drafts (
            draft_hash TEXT PRIMARY KEY,
            revision INTEGER NOT NULL CHECK (revision > 0),
            original_question VARCHAR(180) NOT NULL,
            background VARCHAR(240) NOT NULL,
            spread_id VARCHAR(32) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
    """)


def downgrade():
    op.execute("DROP TABLE tarot_draw_drafts")
