"""plan : jour où il a été écrit (pour l'année de ses dates jj/mm)

Revision ID: 3b4c5d6e7f8a
Revises: 4a5b6c7d8e9f
Create Date: 2026-12-16 16:30:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "3b4c5d6e7f8a"
down_revision: Union[str, None] = "4a5b6c7d8e9f"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("plan_ecrit_le", sa.Date(), nullable=True))
    # Plans existants : jour de leur génération, sinon aujourd'hui (le début le plus proche donne la bonne année)
    op.execute("UPDATE users SET plan_ecrit_le = COALESCE(CAST(plan_genere_at AS DATE), CURRENT_DATE) WHERE plan_objectifs IS NOT NULL")


def downgrade() -> None:
    op.drop_column("users", "plan_ecrit_le")
