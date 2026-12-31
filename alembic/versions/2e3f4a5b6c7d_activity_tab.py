"""onglet Activité : réglage du compte, tracé GPS et courbes, dénivelé dans la liste

Revision ID: 2e3f4a5b6c7d
Revises: 0a1b2c3d4e5f
Create Date: 2026-12-31 20:00:00.000000

"""
import json
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "2e3f4a5b6c7d"
down_revision: Union[str, None] = "0a1b2c3d4e5f"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("activites_active", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("activities", sa.Column("denivele_pos_m", sa.Float(), nullable=True))
    op.add_column("activities", sa.Column("trace_gps", sa.Boolean(), nullable=True))
    op.create_table(
        "activity_tracks",
        sa.Column("activity_id", sa.Integer(), sa.ForeignKey("activities.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("points", sa.Text(), nullable=False),
        sa.Column("apercu", sa.Text(), nullable=True),
    )
    # Activités déjà importées : lues dans leur résumé Garmin
    conn = op.get_bind()
    activities = sa.table("activities", sa.column("id", sa.Integer), sa.column("raw_data", sa.Text),
                          sa.column("denivele_pos_m", sa.Float), sa.column("trace_gps", sa.Boolean))
    for (id_,) in conn.execute(sa.select(activities.c.id).where(activities.c.raw_data.isnot(None))).all():
        try:
            raw = json.loads(conn.execute(sa.select(activities.c.raw_data).where(activities.c.id == id_)).scalar_one())
            gain = raw.get("elevationGain")
            values = {"trace_gps": bool(raw.get("hasPolyline")), "denivele_pos_m": round(float(gain), 1) if gain is not None else None}
        except (ValueError, TypeError, AttributeError):
            continue
        conn.execute(activities.update().where(activities.c.id == id_).values(**values))


def downgrade() -> None:
    op.drop_table("activity_tracks")
    op.drop_column("activities", "trace_gps")
    op.drop_column("activities", "denivele_pos_m")
    op.drop_column("users", "activites_active")
