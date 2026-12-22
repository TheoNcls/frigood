"""tickets de caisse en cours : repris sur un autre appareil

Revision ID: 1b2c3d4e5f6a
Revises: 2c3d4e5f6a7b
Create Date: 2026-12-17 15:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "1b2c3d4e5f6a"
down_revision: Union[str, None] = "2c3d4e5f6a7b"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "receipt_drafts",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("empreinte", sa.String(64), nullable=False),
        sa.Column("enseigne", sa.String(60), nullable=False, server_default=""),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("contenu", sa.Text(), nullable=False),
        sa.UniqueConstraint("user_id", "empreinte", name="uq_receipt_draft"),
    )
    op.create_index("ix_receipt_drafts_user_id", "receipt_drafts", ["user_id"])
    op.create_table(
        "receipt_draft_lines",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("draft_id", sa.Integer(), sa.ForeignKey("receipt_drafts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("action", sa.String(10), nullable=False),
        sa.Column("ingredient_id", sa.Integer(), sa.ForeignKey("ingredients.id", ondelete="SET NULL"), nullable=True),
        sa.Column("nombre", sa.Float(), nullable=True),
        sa.Column("quantite_article", sa.Float(), nullable=True),
        sa.Column("date_peremption", sa.Date(), nullable=True),
        sa.UniqueConstraint("draft_id", "position", name="uq_receipt_draft_line"),
    )


def downgrade() -> None:
    op.drop_table("receipt_draft_lines")
    op.drop_table("receipt_drafts")
