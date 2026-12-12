"""Для входа через провайдера почта и локальный пароль не нужны."""

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"


def upgrade() -> None:
    """Разрешает вход по идентификатору провайдера."""
    # В ранней версии ветки вход уже был применён как 0003 вместо формата экспорта.
    if not op.get_context().as_sql:
        schema = sa.inspect(op.get_bind())
        if "social_id" in {c["name"] for c in schema.get_columns("users")}:
            if "format" not in {c["name"] for c in schema.get_columns("exports")}:
                op.add_column(
                    "exports",
                    sa.Column(
                        "format", sa.String(10), nullable=False, server_default="pptx"
                    ),
                )
            return
    op.add_column("users", sa.Column("social_id", sa.String(200)))
    op.create_unique_constraint("uq_users_social_id", "users", ["social_id"])
    op.alter_column("users", "email", nullable=True)
    op.alter_column("users", "password_hash", nullable=True)


def downgrade() -> None:
    """Возвращает обязательную авторизацию по паролю."""
    # PostgreSQL остановит откат, если уже есть аккаунты без пароля.
    op.alter_column("users", "password_hash", nullable=False)
    op.alter_column("users", "email", nullable=False)
    op.drop_column("users", "social_id")
