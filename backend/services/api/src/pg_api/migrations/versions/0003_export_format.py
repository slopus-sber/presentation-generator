"""Формат экспорта: PPTX или PDF.

Revision ID: 0003
Revises: 0002
"""

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "exports",
        sa.Column("format", sa.String(10), nullable=False, server_default="pptx"),
    )


def downgrade() -> None:
    op.drop_column("exports", "format")
