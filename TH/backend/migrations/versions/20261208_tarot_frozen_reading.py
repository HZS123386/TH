"""Freeze public Tarot prose and retain the validated full reading on the same record."""

from alembic import op

revision = "20261208_tarot_frozen_reading"
down_revision = "20261208_tarot_report_previews"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        ALTER TABLE tarot_report_previews
          ALTER COLUMN payload DROP NOT NULL,
          ADD COLUMN IF NOT EXISTS reading JSONB,
          ADD COLUMN IF NOT EXISTS frozen_cards JSONB NOT NULL DEFAULT '{}',
          ADD COLUMN IF NOT EXISTS report_context JSONB,
          ADD COLUMN IF NOT EXISTS failure_code TEXT;
        ALTER TABLE tarot_receipts
          ADD COLUMN IF NOT EXISTS preview_input_hash TEXT,
          ADD CONSTRAINT tarot_receipt_formal_reading_fk
            FOREIGN KEY (report_id, preview_input_hash)
            REFERENCES tarot_report_previews (report_id, input_hash);
    """)


def downgrade():
    # These columns contain immutable published prose and must survive rollback.
    op.execute("ALTER TABLE tarot_receipts DROP CONSTRAINT tarot_receipt_formal_reading_fk")
