"""Совместный доступ: режим доступа по ссылке, токен ссылки, участники проекта.

Revision ID: 0002
Revises: 0001
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql as pg

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Совместный доступ: режим ссылки и участники."""
    op.add_column(
        "projects",
        sa.Column("access", sa.String(10), nullable=False, server_default="private"),
    )
    op.add_column("projects", sa.Column("share_token", sa.String(64), nullable=True))
    op.create_unique_constraint("uq_projects_share_token", "projects", ["share_token"])
    op.create_table(
        "project_members",
        sa.Column(
            "project_id",
            pg.UUID(as_uuid=True),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "principal_id",
            pg.UUID(as_uuid=True),
            sa.ForeignKey("principals.id", ondelete="CASCADE"),
            primary_key=True,
            index=True,
        ),
        sa.Column(
            "joined_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )


def downgrade() -> None:
    """Откат совместного доступа."""
    op.drop_table("project_members")
    op.drop_constraint("uq_projects_share_token", "projects", type_="unique")
    op.drop_column("projects", "share_token")
    op.drop_column("projects", "access")
