"""tickets de caisse : noms associés aux aliments, historique des prix, tickets déjà ajoutés

Revision ID: 2c3d4e5f6a7b
Revises: 3b4c5d6e7f8a
Create Date: 2026-12-17 12:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "2c3d4e5f6a7b"
down_revision: Union[str, None] = "3b4c5d6e7f8a"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "receipt_products",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("enseigne", sa.String(60), nullable=False, server_default=""),
        sa.Column("libelle", sa.String(120), nullable=False),
        sa.Column("ingredient_id", sa.Integer(), sa.ForeignKey("ingredients.id", ondelete="SET NULL"), nullable=True),
        sa.Column("ignore", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("quantite", sa.Float(), nullable=True),
        sa.Column("prix", sa.Float(), nullable=True),
        sa.Column("prix_unite", sa.String(10), nullable=True),
        sa.Column("prix_date", sa.Date(), nullable=True),
        sa.UniqueConstraint("user_id", "enseigne", "libelle", name="uq_receipt_product"),
    )
    op.create_index("ix_receipt_products_user_id", "receipt_products", ["user_id"])
    op.create_index("ix_receipt_products_ingredient_id", "receipt_products", ["ingredient_id"])
    op.create_table(
        "price_history",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("receipt_product_id", sa.Integer(), sa.ForeignKey("receipt_products.id", ondelete="SET NULL"), nullable=True),
        sa.Column("ingredient_id", sa.Integer(), sa.ForeignKey("ingredients.id", ondelete="SET NULL"), nullable=True),
        sa.Column("enseigne", sa.String(60), nullable=False, server_default=""),
        sa.Column("libelle", sa.String(120), nullable=False),
        sa.Column("prix", sa.Float(), nullable=False),
        sa.Column("prix_unite", sa.String(10), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
    )
    op.create_index("ix_price_history_user_id", "price_history", ["user_id"])
    op.create_index("ix_price_history_receipt_product_id", "price_history", ["receipt_product_id"])
    op.create_index("ix_price_history_ingredient_id", "price_history", ["ingredient_id"])
    op.create_table(
        "receipts",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("empreinte", sa.String(64), nullable=False),
        sa.Column("enseigne", sa.String(60), nullable=True),
        sa.Column("date", sa.Date(), nullable=True),
        sa.Column("total", sa.Float(), nullable=True),
        sa.UniqueConstraint("user_id", "empreinte", name="uq_receipt_empreinte"),
    )
    op.create_index("ix_receipts_user_id", "receipts", ["user_id"])


def downgrade() -> None:
    op.drop_table("receipts")
    op.drop_table("price_history")
    op.drop_table("receipt_products")
