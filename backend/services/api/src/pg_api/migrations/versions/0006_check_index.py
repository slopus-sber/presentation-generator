"""Индекс доклада для автопроверки цифр, дат и фамилий на слайдах.

Revision ID: 0006
Revises: 0005
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql as pg

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Колонка с индексом доклада у документа."""
    op.add_column("decks", sa.Column("check_index", pg.JSONB(), nullable=True))


def downgrade() -> None:
    """Убирает индекс доклада."""
    op.drop_column("decks", "check_index")
