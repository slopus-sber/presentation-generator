"""Начальная схема.

Владельцы, пользователи, проекты, источники, чат, запуски, документы,
журнал правок, экспорты.

Revision ID: 0001
Revises:
"""

from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql as pg

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def _id() -> sa.Column[Any]:
    """Первичный ключ id (UUID)."""
    return sa.Column("id", pg.UUID(as_uuid=True), primary_key=True)


def _created() -> sa.Column[Any]:
    """Время создания строки, по умолчанию — now()."""
    return sa.Column(
        "created_at",
        sa.DateTime(timezone=True),
        server_default=sa.func.now(),
        nullable=False,
    )


def _project_fk() -> sa.Column[Any]:
    """Ссылка на проект; строка удаляется вместе с проектом."""
    return sa.Column(
        "project_id",
        pg.UUID(as_uuid=True),
        sa.ForeignKey("projects.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )


def _create_accounts() -> None:
    """Таблицы учётных записей и проектов: users, principals, projects, sources."""
    op.create_table(
        "users",
        _id(),
        sa.Column("email", sa.String(320), nullable=False, unique=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("password_hash", sa.Text, nullable=False),
        _created(),
    )
    op.create_table(
        "principals",
        _id(),
        sa.Column(
            "user_id",
            pg.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            unique=True,
        ),
        _created(),
    )
    op.create_table(
        "projects",
        _id(),
        sa.Column(
            "owner_id",
            pg.UUID(as_uuid=True),
            sa.ForeignKey("principals.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("slide_count", sa.Integer, nullable=False),
        _created(),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )
    op.create_table(
        "sources",
        _id(),
        _project_fk(),
        sa.Column("name", sa.String(300), nullable=False),
        sa.Column("s3_key", sa.Text, nullable=False),
        sa.Column("size", sa.Integer, nullable=False),
        _created(),
    )


def _create_project_data() -> None:
    """Таблицы данных проекта: messages, runs, decks, deck_ops, exports."""
    op.create_table(
        "messages",
        _id(),
        _project_fk(),
        sa.Column("role", sa.String(20), nullable=False),
        sa.Column("text", sa.Text, nullable=False),
        sa.Column("meta", pg.JSONB, nullable=False, server_default="{}"),
        _created(),
    )
    op.create_table(
        "runs",
        _id(),
        _project_fk(),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("error", sa.Text),
        sa.Column("revision", sa.Integer),
        _created(),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
    )
    op.create_table(
        "decks",
        sa.Column(
            "project_id",
            pg.UUID(as_uuid=True),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("revision", sa.Integer, nullable=False),
        sa.Column("document", pg.JSONB, nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )
    op.create_table(
        "deck_ops",
        sa.Column("id", sa.BigInteger, primary_key=True, autoincrement=True),
        _project_fk(),
        sa.Column("revision", sa.Integer, nullable=False),
        sa.Column("op", pg.JSONB, nullable=False),
        sa.Column("author", sa.String(20), nullable=False),
        _created(),
        sa.UniqueConstraint("project_id", "revision"),
    )
    op.create_table(
        "exports",
        _id(),
        _project_fk(),
        sa.Column("revision", sa.Integer, nullable=False),
        sa.Column("s3_key", sa.Text, nullable=False),
        _created(),
    )


def upgrade() -> None:
    """Создаёт таблицы."""
    _create_accounts()
    _create_project_data()


def downgrade() -> None:
    """Удаляет таблицы."""
    for table in (
        "exports",
        "deck_ops",
        "decks",
        "runs",
        "messages",
        "sources",
        "projects",
        "principals",
        "users",
    ):
        op.drop_table(table)
