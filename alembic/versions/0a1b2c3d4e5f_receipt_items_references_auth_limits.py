"""anciens tickets lisibles, références produit, limite d'essais, code par mail, séance à renvoyer sur la montre

Revision ID: 0a1b2c3d4e5f
Revises: 1b2c3d4e5f6a
Create Date: 2026-12-22 15:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "0a1b2c3d4e5f"
down_revision: Union[str, None] = "1b2c3d4e5f6a"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "receipt_items",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("receipt_id", sa.Integer(), sa.ForeignKey("receipts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("libelle", sa.String(120), nullable=False),
        sa.Column("reference", sa.String(40), nullable=True),
        sa.Column("nombre", sa.Float(), nullable=True),
        sa.Column("poids_g", sa.Float(), nullable=True),
        sa.Column("prix", sa.Float(), nullable=True),
        sa.Column("prix_unite", sa.String(10), nullable=True),
        sa.Column("total", sa.Float(), nullable=True),
        sa.Column("action", sa.String(10), nullable=False),
        sa.Column("ingredient_id", sa.Integer(), sa.ForeignKey("ingredients.id", ondelete="SET NULL"), nullable=True),
        sa.Column("quantite", sa.Float(), nullable=True),
    )
    op.create_index("ix_receipt_items_receipt_id", "receipt_items", ["receipt_id"])

    op.add_column("receipt_products", sa.Column("reference", sa.String(40), nullable=True))
    op.drop_constraint("uq_receipt_product", "receipt_products", type_="unique")
    op.create_index("uq_receipt_product_libelle", "receipt_products", ["user_id", "enseigne", "libelle"], unique=True,
                    postgresql_where=sa.text("reference IS NULL"))
    op.create_index("uq_receipt_product_reference", "receipt_products", ["user_id", "enseigne", "reference"], unique=True,
                    postgresql_where=sa.text("reference IS NOT NULL"))

    op.add_column("tasks", sa.Column("garmin_a_renvoyer", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("users", sa.Column("session_version", sa.Integer(), nullable=False, server_default="0"))

    op.create_table(
        "auth_attempts",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("action", sa.String(12), nullable=False),
        sa.Column("email", sa.String(255), nullable=False),
        sa.Column("ip", sa.String(64), nullable=True),
    )
    op.create_index("ix_auth_attempts_created_at", "auth_attempts", ["created_at"])
    op.create_index("ix_auth_attempts_email", "auth_attempts", ["action", "email", "created_at"])
    op.create_table(
        "password_codes",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("code_hash", sa.String(64), nullable=False),
        sa.Column("expire_le", sa.DateTime(), nullable=False),
        sa.Column("essais", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    op.drop_table("password_codes")
    op.drop_table("auth_attempts")
    op.drop_column("users", "session_version")
    op.drop_column("tasks", "garmin_a_renvoyer")
    op.drop_index("uq_receipt_product_reference", table_name="receipt_products")
    op.drop_index("uq_receipt_product_libelle", table_name="receipt_products")
    # Échoue si deux produits de même nom ont été retenus avec des références différentes : à trier avant de revenir en arrière
    op.create_unique_constraint("uq_receipt_product", "receipt_products", ["user_id", "enseigne", "libelle"])
    op.drop_column("receipt_products", "reference")
    op.drop_table("receipt_items")
