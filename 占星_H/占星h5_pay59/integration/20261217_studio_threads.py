"""Store staff consultations separately from all H5 visitors and orders."""
from alembic import op

revision = "20261217_studio_threads"
down_revision = "20261217_lunamu_event_report"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE studio_threads(
            id UUID PRIMARY KEY, edited_by TEXT NOT NULL, title TEXT NOT NULL, folder TEXT NOT NULL,
            archived BOOLEAN NOT NULL DEFAULT FALSE, revision INTEGER NOT NULL DEFAULT 1,
            draft JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
    """)
    op.execute("CREATE INDEX studio_threads_recent ON studio_threads(updated_at DESC)")
    op.execute("""
        CREATE TABLE studio_entries(
            id UUID PRIMARY KEY, thread_id UUID NOT NULL REFERENCES studio_threads(id) ON DELETE CASCADE,
            fingerprint TEXT NOT NULL, subject JSONB NOT NULL, reading JSONB,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
    """)
    op.execute("CREATE INDEX studio_entries_history ON studio_entries(thread_id,created_at DESC)")
    op.execute("CREATE INDEX studio_entries_match ON studio_entries(thread_id,fingerprint,created_at DESC)")
    op.execute("CREATE UNIQUE INDEX studio_one_generation ON studio_entries(thread_id) WHERE reading IS NULL")


def downgrade():
    op.execute("DROP TABLE studio_entries")
    op.execute("DROP TABLE studio_threads")
