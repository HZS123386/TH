"""Restore the additive layout used by the December 10 delivery queue."""

from alembic import op

revision = "20261210_tarot_aux_delivery"
down_revision = "20261210_tarot_locked_draw"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        ALTER TABLE report_model_usage ADD COLUMN IF NOT EXISTS usage_event_id UUID UNIQUE;
        CREATE TABLE IF NOT EXISTS tarot_model_usage_pending (
            event_id UUID PRIMARY KEY,
            payload JSONB NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS ix_tarot_model_usage_due ON tarot_model_usage_pending (created_at, event_id);
        ALTER TABLE tarot_meta_reveals
            ADD COLUMN IF NOT EXISTS event_name TEXT NOT NULL DEFAULT 'TarotReveal',
            ADD COLUMN IF NOT EXISTS user_data JSONB,
            ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now();
        CREATE INDEX IF NOT EXISTS ix_tarot_meta_checkout_due ON tarot_meta_reveals (next_attempt_at, event_id)
            WHERE event_name = 'InitiateCheckout' AND confirmed_at IS NULL AND user_data IS NOT NULL;
    """)


def downgrade():
    # Older code ignores the additive fields. Preserve event IDs and undelivered records.
    op.execute("""
        DROP INDEX IF EXISTS ix_tarot_meta_checkout_due;
        DROP INDEX IF EXISTS ix_tarot_model_usage_due;
    """)
