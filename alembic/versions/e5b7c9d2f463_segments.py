"""segments personnels et leurs passages, tracé simplifié pour la carte de toutes les sorties

Revision ID: e5b7c9d2f463
Revises: d1a4b6c8e352
Create Date: 2027-01-01 22:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "e5b7c9d2f463"
down_revision: Union[str, None] = "d1a4b6c8e352"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "segments",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("nom", sa.String(80), nullable=False),
        sa.Column("sport", sa.String(50), nullable=False),
        sa.Column("ligne", sa.Text(), nullable=False),
        sa.Column("distance_m", sa.Float(), nullable=False),
        sa.Column("d_plus_m", sa.Float(), nullable=True),
        sa.Column("pente", sa.Float(), nullable=True),
    )
    op.create_index("ix_segments_user_id", "segments", ["user_id"])
    op.create_table(
        "segment_efforts",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("segment_id", sa.Integer(), sa.ForeignKey("segments.id", ondelete="CASCADE"), nullable=False),
        sa.Column("activity_id", sa.Integer(), sa.ForeignKey("activities.id", ondelete="CASCADE"), nullable=False),
        sa.Column("de", sa.Integer(), nullable=False),
        sa.Column("a", sa.Integer(), nullable=False),
        sa.Column("secondes", sa.Float(), nullable=False),
        sa.Column("fc", sa.Integer(), nullable=True),
        sa.Column("watts", sa.Integer(), nullable=True),
    )
    op.create_index("ix_segment_efforts_segment_id", "segment_efforts", ["segment_id"])
    op.create_index("ix_segment_efforts_activity_id", "segment_efforts", ["activity_id"])
    op.add_column("activity_tracks", sa.Column("carte", sa.Text(), nullable=True))
    op.add_column("activity_tracks", sa.Column("segments_vus", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("activity_tracks", "segments_vus")
    op.drop_column("activity_tracks", "carte")
    op.drop_table("segment_efforts")
    op.drop_table("segments")
