"""Совместный доступ: роли владельца и участников по режиму ссылки."""

import uuid

import pytest
from pg_api.access import allows, new_token, role_for
from pg_api.db import Project

OWNER = uuid.uuid4()
GUEST = uuid.uuid4()


def _project(access: str) -> Project:
    return Project(id=uuid.uuid4(), owner_id=OWNER, title="Т", access=access)


@pytest.mark.parametrize("mode", ["private", "view", "edit"])
def test_owner_always_owner(mode):
    assert role_for(_project(mode), OWNER, is_member=False) == "owner"


def test_private_closes_link_even_for_members():
    assert role_for(_project("private"), GUEST, is_member=True) is None


def test_link_modes_give_roles_to_members_only():
    assert role_for(_project("view"), GUEST, is_member=True) == "viewer"
    assert role_for(_project("edit"), GUEST, is_member=True) == "editor"
    assert role_for(_project("edit"), GUEST, is_member=False) is None
    assert role_for(_project("edit"), None, is_member=False) is None


def test_allows_ranks():
    assert allows("owner", "editor") and allows("editor", "viewer") and allows("viewer", "viewer")
    assert not allows("viewer", "editor") and not allows("editor", "owner") and not allows(None, "viewer")


def test_tokens_are_unique_and_url_safe():
    tokens = {new_token() for _ in range(100)}
    assert len(tokens) == 100
    assert all(len(t) >= 32 and "/" not in t and "+" not in t for t in tokens)
