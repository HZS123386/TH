"""Reserve a checkout before the draw has a complete report or a claim code."""

from alembic import op

revision = "20261213_tarot_first_pick"
down_revision = "20261210_tarot_aux_delivery"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        -- Refuse a mislabeled delivery database before changing checkout constraints.
        SELECT locked_draw FROM tarot_draw_drafts LIMIT 0;
        SELECT usage_event_id FROM report_model_usage LIMIT 0;
        SELECT event_id, payload, created_at FROM tarot_model_usage_pending LIMIT 0;
        SELECT event_name, user_data, next_attempt_at FROM tarot_meta_reveals LIMIT 0;
        ALTER TABLE tarot_receipts
            ADD COLUMN pending_draw_hash TEXT,
            ALTER COLUMN claim_code DROP NOT NULL,
            ADD CONSTRAINT tarot_pending_draw CHECK (
                (pending_draw_hash IS NULL AND claim_code IS NOT NULL)
                OR (pending_draw_hash IS NOT NULL AND claim_code IS NULL AND NOT checkout_requested
                    AND cards='[]'::jsonb AND paid_reading IS NULL AND staged_draft_hash IS NULL
                    AND preview_input_hash IS NULL AND accepted_at IS NULL AND sent_at IS NULL)
            );
        DROP INDEX tarot_checkout_report;
        CREATE UNIQUE INDEX tarot_checkout_report ON tarot_receipts(report_id)
            WHERE checkout_requested OR pending_draw_hash IS NOT NULL;
    """)


def downgrade():
    # Refuse rollback while an early order still needs its draw credential.
    op.execute("""
        ALTER TABLE tarot_receipts ALTER COLUMN claim_code SET NOT NULL;
        DROP INDEX tarot_checkout_report;
        CREATE UNIQUE INDEX tarot_checkout_report ON tarot_receipts(report_id) WHERE checkout_requested;
        ALTER TABLE tarot_receipts DROP CONSTRAINT tarot_pending_draw, DROP COLUMN pending_draw_hash;
    """)
