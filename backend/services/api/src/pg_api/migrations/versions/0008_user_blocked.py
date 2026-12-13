"""Блокировка пользователя администратором.

Revision ID: 0008
Revises: 0007
"""

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Флаг блокировки; существующие аккаунты не заблокированы."""
    op.add_column(
        "users",
        sa.Column("blocked", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    """Убирает флаг блокировки."""
    op.drop_column("users", "blocked")
