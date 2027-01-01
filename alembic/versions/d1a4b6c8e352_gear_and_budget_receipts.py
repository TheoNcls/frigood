"""matériel (chaussures, vélo, pièces) et tickets comptés seulement dans le budget

Revision ID: d1a4b6c8e352
Revises: c8f3d5e0b241
Create Date: 2027-01-01 20:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "d1a4b6c8e352"
down_revision: Union[str, None] = "c8f3d5e0b241"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "gear",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("nom", sa.String(80), nullable=False),
        sa.Column("genre", sa.String(12), nullable=False),
        sa.Column("parent_id", sa.Integer(), sa.ForeignKey("gear.id", ondelete="CASCADE"), nullable=True),
        sa.Column("debut", sa.Date(), nullable=False),
        sa.Column("fin", sa.Date(), nullable=True),
        sa.Column("km_depart", sa.Float(), nullable=False, server_default="0"),
        sa.Column("limite_km", sa.Float(), nullable=True),
        sa.Column("alerte_le", sa.Date(), nullable=True),
    )
    op.create_index("ix_gear_user_id", "gear", ["user_id"])
    op.create_table(
        "gear_sports",
        sa.Column("gear_id", sa.Integer(), sa.ForeignKey("gear.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("activity_type_id", sa.Integer(), sa.ForeignKey("activity_types.id", ondelete="CASCADE"), primary_key=True),
    )
    op.create_table(
        "activity_gear",
        sa.Column("activity_id", sa.Integer(), sa.ForeignKey("activities.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("gear_id", sa.Integer(), sa.ForeignKey("gear.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("utilise", sa.Boolean(), nullable=False),
    )
    op.add_column("receipts", sa.Column("budget_seul", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("receipt_drafts", sa.Column("budget_seul", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("receipt_drafts", "budget_seul")
    op.drop_column("receipts", "budget_seul")
    op.drop_table("activity_gear")
    op.drop_table("gear_sports")
    op.drop_table("gear")
