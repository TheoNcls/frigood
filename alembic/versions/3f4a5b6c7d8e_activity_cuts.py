"""activités réduites : portions retirées et chiffres d'origine

Revision ID: 3f4a5b6c7d8e
Revises: 2e3f4a5b6c7d
Create Date: 2026-12-31 21:30:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "3f4a5b6c7d8e"
down_revision: Union[str, None] = "2e3f4a5b6c7d"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("activity_tracks", sa.Column("coupes", sa.Text(), nullable=True))
    op.add_column("activity_tracks", sa.Column("original", sa.Text(), nullable=True))


def downgrade() -> None:
    # Les activités réduites reprennent leurs chiffres d'origine
    conn = op.get_bind()
    conn.execute(sa.text("""
        UPDATE activities a SET raw_data = o.j->>'raw_data', duree_min = (o.j->>'duree_min')::int, calories = (o.j->>'calories')::float,
            distance_km = (o.j->>'distance_km')::float, freq_cardiaque_moy = (o.j->>'freq_cardiaque_moy')::int,
            denivele_pos_m = (o.j->>'denivele_pos_m')::float
        FROM (SELECT activity_id, original::json AS j FROM activity_tracks WHERE original IS NOT NULL) o WHERE o.activity_id = a.id"""))
    op.drop_column("activity_tracks", "original")
    op.drop_column("activity_tracks", "coupes")
