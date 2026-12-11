"""Associate new Tarot activity with its visit and measurement."""

from alembic import op

revision = "20261208_tarot_journeys"
down_revision = "20261208_merge_h5_tarot"
branch_labels = None
depends_on = None


def _create_index(name, table, definition):
    # Reuse an index retained during rollback, while an unrelated name collision still fails.
    op.execute(f"""
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_index
                WHERE indexrelid=to_regclass('{name}') AND indrelid=to_regclass('{table}') AND indisvalid
            ) THEN
                CREATE INDEX {name} ON {table} {definition};
            END IF;
        END $$;
    """)


def upgrade():
    op.execute("""
        ALTER TABLE tarot_activity
          ADD COLUMN IF NOT EXISTS session_id UUID,
          ADD COLUMN IF NOT EXISTS measurement_id UUID,
          ADD COLUMN IF NOT EXISTS report_id TEXT,
          ADD COLUMN IF NOT EXISTS occurred_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS conversion_mode TEXT CHECK (conversion_mode IN ('h5_payment', 'line_friend')),
          ADD COLUMN IF NOT EXISTS context JSONB
    """)
    _create_index("ix_tarot_activity_session", "tarot_activity",
                  "(session_id, visitor_hash, recorded_at) WHERE session_id IS NOT NULL")
    _create_index("ix_tarot_activity_mode_visits", "tarot_activity",
                  "(conversion_mode, COALESCE(occurred_at,recorded_at)) WHERE event = 'session_opened'")
    _create_index("ix_tarot_activity_report", "tarot_activity", "(report_id) WHERE report_id IS NOT NULL")
    _create_index("ix_tarot_receipts_report_lookup", "tarot_receipts", "(report_id)")


def downgrade():
    # Move only the Alembic version back so the legacy app can restart without losing visit attribution.
    pass
