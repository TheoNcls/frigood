"""objectif de calories selon le sport ; meilleurs temps et tracé résumé de chaque parcours

Revision ID: b7e2c4d9a130
Revises: 3f4a5b6c7d8e
Create Date: 2026-12-31 23:30:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "b7e2c4d9a130"
down_revision: Union[str, None] = "3f4a5b6c7d8e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("sport_kcal_pct", sa.Integer(), nullable=True))
    op.add_column("users", sa.Column("sport_kcal_inclus", sa.Integer(), nullable=True))
    # Rempli à la demande par l'appli (track_resume), à partir des points déjà en base
    op.add_column("activity_tracks", sa.Column("resume", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("activity_tracks", "resume")
    op.drop_column("users", "sport_kcal_inclus")
    op.drop_column("users", "sport_kcal_pct")
