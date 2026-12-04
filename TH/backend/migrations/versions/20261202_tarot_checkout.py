"""Link Tarot receipts to the shared payment ledger and save the paid reading."""

from alembic import op
from sqlalchemy import text

revision = "20261202_tarot_checkout"
down_revision = "20261129_astro_meta_click"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        ALTER TABLE tarot_receipts ADD COLUMN checkout_requested BOOLEAN NOT NULL DEFAULT FALSE,
            ADD COLUMN paid_reading JSONB
    """)
    op.execute("CREATE UNIQUE INDEX tarot_checkout_report ON tarot_receipts(report_id) WHERE checkout_requested")
    op.execute("""
        ALTER TABLE life_card_payments
            ALTER COLUMN report_id DROP NOT NULL,
            ADD COLUMN tarot_receipt_hash TEXT UNIQUE REFERENCES tarot_receipts(request_hash),
            ADD CONSTRAINT payment_has_one_report CHECK (num_nonnulls(report_id, tarot_receipt_hash) = 1)
    """)


def downgrade():
    if op.get_bind().execute(text("SELECT 1 FROM tarot_receipts WHERE checkout_requested LIMIT 1")).first():
        raise RuntimeError("Cannot downgrade while Tarot payment records exist.")
    op.execute("""
        ALTER TABLE life_card_payments DROP CONSTRAINT payment_has_one_report,
            DROP COLUMN tarot_receipt_hash, ALTER COLUMN report_id SET NOT NULL
    """)
    op.execute("ALTER TABLE tarot_receipts DROP COLUMN paid_reading, DROP COLUMN checkout_requested")
