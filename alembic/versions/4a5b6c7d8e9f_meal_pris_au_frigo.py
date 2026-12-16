"""repas : quantité prise au frigo ; historique : plat pour lequel un ingrédient a été pris

Revision ID: 4a5b6c7d8e9f
Revises: 5f6a7b8c9d0e
Create Date: 2026-12-16 12:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "4a5b6c7d8e9f"
down_revision: Union[str, None] = "5f6a7b8c9d0e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("meal_logs", sa.Column("pris_au_frigo", sa.Float(), nullable=False, server_default="0"))
    # Repas déjà enregistrés : d'après l'historique du frigo
    op.execute("""
        UPDATE meal_logs SET pris_au_frigo = h.total
        FROM (SELECT meal_log_id, -SUM(quantite) AS total FROM fridge_history
              WHERE action = 'repas' AND quantite < 0 AND meal_log_id IS NOT NULL GROUP BY meal_log_id) h
        WHERE h.meal_log_id = meal_logs.id
    """)
    op.add_column("fridge_history", sa.Column("preparation_id", sa.Integer(), nullable=True))
    op.create_foreign_key("fk_fridge_history_preparation", "fridge_history", "preparations", ["preparation_id"], ["id"], ondelete="SET NULL")
    op.create_index("ix_fridge_history_preparation_id", "fridge_history", ["preparation_id"])


def downgrade() -> None:
    op.drop_index("ix_fridge_history_preparation_id", table_name="fridge_history")
    op.drop_constraint("fk_fridge_history_preparation", "fridge_history", type_="foreignkey")
    op.drop_column("fridge_history", "preparation_id")
    op.drop_column("meal_logs", "pris_au_frigo")
