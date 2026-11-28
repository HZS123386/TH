"""Store one astrology AddToCart delivery per anonymous visitor and pixel."""

from alembic import op

revision = "20261129_astro_meta_click"
down_revision = "20261129_tarot_meta_reveal"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE astro_meta_clicks (
            pixel_id TEXT NOT NULL,
            event_id UUID NOT NULL,
            event_time BIGINT NOT NULL,
            source_path TEXT NOT NULL CHECK (source_path IN ('/', '/index.html', '/thai-landing/', '/thai-landing/index.html')),
            confirmed_at TIMESTAMPTZ,
            PRIMARY KEY (pixel_id, event_id)
        )
    """)


def downgrade():
    op.execute("DROP TABLE astro_meta_clicks")
