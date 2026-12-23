"""Keep Mira's ten completed chat turns separate from report generation attempts."""

from alembic import op

revision = "20261214_mira_chat"
down_revision = "20261213_tarot_first_pick"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE mira_chats (
            request_hash TEXT PRIMARY KEY REFERENCES tarot_receipts(request_hash) ON DELETE CASCADE,
            free_context JSONB NOT NULL DEFAULT '[]',
            turns JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_array_length(turns) <= 10),
            lease TEXT,
            lease_until DOUBLE PRECISION NOT NULL DEFAULT 0
        )
    """)


def downgrade():
    op.execute("""
        LOCK TABLE mira_chats IN ACCESS EXCLUSIVE MODE;
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM mira_chats) THEN
                RAISE EXCEPTION 'Cannot downgrade while Mira chat records exist';
            END IF;
        END $$;
        DROP TABLE mira_chats;
    """)
