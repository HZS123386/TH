"""Record device classes on Tarot visits after the astrology device migration."""

from alembic import op

revision = "20261128_visit_devices"
down_revision = "20261128_landing_device_stats"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        ALTER TABLE tarot_activity ADD COLUMN device_type TEXT
            CHECK (device_type IN ('mobile', 'desktop', 'tablet', 'unknown'))
    """)
    op.execute("""
        CREATE INDEX ix_tarot_activity_visits
        ON tarot_activity (recorded_at DESC, id DESC) WHERE event='visit'
    """)


def downgrade():
    op.execute("DROP INDEX ix_tarot_activity_visits")
    op.execute("ALTER TABLE tarot_activity DROP COLUMN device_type")
