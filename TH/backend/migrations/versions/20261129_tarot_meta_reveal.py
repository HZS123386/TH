"""Remember which Tarot flip events Meta has confirmed."""

from alembic import op

revision = "20261129_tarot_meta_reveal"
down_revision = "20261128_visit_devices"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE tarot_meta_reveals (
            pixel_id TEXT NOT NULL,
            event_id UUID NOT NULL,
            event_time BIGINT NOT NULL,
            source_path TEXT NOT NULL CHECK (source_path IN ('/', '/tarot/')),
            confirmed_at TIMESTAMPTZ,
            PRIMARY KEY (pixel_id, event_id)
        )
    """)


def downgrade():
    op.execute("DROP TABLE tarot_meta_reveals")
