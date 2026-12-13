"""Переключатель проверки по докладу.

Revision ID: 0007
Revises: 0006
"""

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Колонка-переключатель; у презентаций по теме проверка выключена."""
    op.add_column(
        "decks",
        sa.Column(
            "check_enabled", sa.Boolean(), nullable=False, server_default=sa.true()
        ),
    )
    op.execute(
        "UPDATE decks SET check_enabled = false "
        "WHERE check_index ->> 'has_report' = 'false'"
    )


def downgrade() -> None:
    """Убирает переключатель."""
    op.drop_column("decks", "check_enabled")
