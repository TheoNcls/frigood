"""liste de courses et recettes prévues

Revision ID: c8f3d5e0b241
Revises: b7e2c4d9a130
Create Date: 2027-01-01 18:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "c8f3d5e0b241"
down_revision: Union[str, None] = "b7e2c4d9a130"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "shopping_items",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("ingredient_id", sa.Integer(), sa.ForeignKey("ingredients.id", ondelete="SET NULL"), nullable=True),
        sa.Column("libelle", sa.String(200), nullable=False),
        sa.Column("quantite", sa.Float(), nullable=True),
        sa.Column("quantite_recettes", sa.Float(), nullable=True),
        sa.Column("pour", sa.String(300), nullable=True),
        sa.Column("coche", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_index("ix_shopping_items_user_id", "shopping_items", ["user_id"])
    op.create_index("uq_shopping_item_ingredient", "shopping_items", ["user_id", "ingredient_id"], unique=True,
                    postgresql_where=sa.text("ingredient_id IS NOT NULL"))
    op.create_table(
        "shopping_plans",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("recipe_id", sa.Integer(), sa.ForeignKey("recipes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("portions", sa.Float(), nullable=False),
        sa.UniqueConstraint("user_id", "recipe_id", name="uq_shopping_plan"),
    )
    op.create_index("ix_shopping_plans_user_id", "shopping_plans", ["user_id"])


def downgrade() -> None:
    op.drop_table("shopping_plans")
    op.drop_table("shopping_items")
