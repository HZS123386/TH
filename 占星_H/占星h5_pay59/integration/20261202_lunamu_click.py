"""Accept the ZX landing path in the shared, deduplicated Meta event table."""
from alembic import op

revision = "20261202_lunamu_click"
down_revision = "20261129_astro_meta_click"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        ALTER TABLE astro_meta_clicks
          DROP CONSTRAINT astro_meta_clicks_source_path_check,
          ADD CONSTRAINT astro_meta_clicks_source_path_check
          CHECK (source_path IN ('/', '/index.html', '/thai-landing/', '/thai-landing/index.html', '/zx/', '/zx/index.html'))
    """)


def downgrade():
    # Keep previously recorded ZX attribution. Apply the former restriction to future writes.
    op.execute("""
        ALTER TABLE astro_meta_clicks
          DROP CONSTRAINT astro_meta_clicks_source_path_check,
          ADD CONSTRAINT astro_meta_clicks_source_path_check
          CHECK (source_path IN ('/', '/index.html', '/thai-landing/', '/thai-landing/index.html')) NOT VALID
    """)
