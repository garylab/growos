"""Brand assignments are independent and never promote an account to administrator."""
import uuid
from datetime import UTC, datetime
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from app.api.deps import Principal, get_editable_brand
from app.api.routes.auth import create_user, set_member_role
from app.models import AccountMembership, Brand, BrandMember, User
from app.schemas.auth import RoleIn, UserCreate


def fake_db():
    db = MagicMock()
    db.scalar.side_effect = [None, uuid.uuid4()]
    db.get.return_value = Brand(id=uuid.uuid4(), name="Brand", slug="brand", brand_name="Brand")

    def fill_ids():
        for call in db.add.call_args_list:
            obj = call.args[0]
            if not obj.id:
                obj.id = uuid.uuid4()
            if isinstance(obj, User):
                obj.is_active = True
                obj.created_at = datetime.now(UTC)

    db.flush.side_effect = fill_ids
    return db


def test_create_person_with_distinct_brand_roles():
    db = fake_db()
    first, second = uuid.uuid4(), uuid.uuid4()
    user = create_user(UserCreate(email="alex@example.com", password="test-password", brand_assignments=[
        {"brand_id": first, "role": "owner"}, {"brand_id": second, "role": "viewer"},
    ]), db, Principal(is_system=True))
    assert user.role == "member"
    rows = [call.args[0] for call in db.add.call_args_list if isinstance(call.args[0], BrandMember)]
    assert {(row.brand_id, row.role) for row in rows} == {(first, "owner"), (second, "viewer")}
    assert all(row.user_id == user.id for row in rows)
    db.commit.assert_called_once()


def test_brand_assignment_cannot_grant_account_admin():
    db = fake_db()
    with pytest.raises(HTTPException) as error:
        create_user(UserCreate(email="alex@example.com", password="test-password", brand_assignments=[
            {"brand_id": uuid.uuid4(), "role": "admin"},
        ]), db, Principal(is_system=True))
    assert error.value.status_code == 400
    db.add.assert_not_called()
    db.commit.assert_not_called()


def test_duplicate_assignment_is_rejected_before_account_creation():
    db = fake_db()
    pid = uuid.uuid4()
    with pytest.raises(HTTPException) as error:
        create_user(UserCreate(email="alex@example.com", password="test-password", brand_assignments=[
            {"brand_id": pid, "role": "owner"}, {"brand_id": pid, "role": "viewer"},
        ]), db, Principal(is_system=True))
    assert error.value.status_code == 400
    db.add.assert_not_called()


def test_missing_brand_does_not_create_partial_account():
    db = fake_db()
    db.get.return_value = None
    with pytest.raises(HTTPException) as error:
        create_user(UserCreate(email="alex@example.com", password="test-password", brand_assignments=[
            {"brand_id": uuid.uuid4(), "role": "viewer"},
        ]), db, Principal(is_system=True))
    assert error.value.status_code == 404
    db.add.assert_not_called()


def test_existing_brand_ids_payload_remains_supported():
    db = fake_db()
    pid = uuid.uuid4()
    user = create_user(UserCreate(email="alex@example.com", password="test-password", role="viewer", brand_ids=[pid]), db, Principal(is_system=True))
    row = db.add.call_args_list[-1].args[0]
    assert user.role == "member"
    assert row.brand_id == pid and row.role == "viewer"


@pytest.mark.parametrize("acting_role,allowed", [("owner", True), ("editor", False), ("viewer", False)])
def test_only_brand_admin_can_assign_roles(monkeypatch, acting_role, allowed):
    db = fake_db()
    acting = User(id=uuid.uuid4(), role="member")
    target = User(id=uuid.uuid4(), email="alex@example.com", name="Alex", role="member", is_active=True)
    brand = Brand(id=uuid.uuid4(), account_id=uuid.uuid4())
    existing = BrandMember(brand_id=brand.id, user_id=target.id, role="viewer", created_at=datetime.now(UTC))
    db.get.side_effect = lambda model, key, **kwargs: AccountMembership(role="member", is_active=True) if model is AccountMembership else target
    db.scalar.side_effect = None
    db.scalar.return_value = existing
    monkeypatch.setattr("app.api.deps.member_role", lambda *_: acting_role)
    if allowed:
        result = set_member_role(target.id, RoleIn(role="owner"), brand, db, Principal(user=acting))
        assert result.role == "owner" and result.user_role == "member"
        assert target.role == "member"
    else:
        with pytest.raises(HTTPException) as error:
            set_member_role(target.id, RoleIn(role="owner"), brand, db, Principal(user=acting))
        assert error.value.status_code == 403
        db.commit.assert_not_called()


def test_viewer_on_one_brand_cannot_edit_it_despite_admin_on_another(monkeypatch):
    first, second = uuid.uuid4(), uuid.uuid4()
    db = fake_db()
    db.get.side_effect = lambda model, pid: Brand(id=pid)
    principal = Principal(user=User(id=uuid.uuid4(), role="member"))
    monkeypatch.setattr("app.api.deps.member_role", lambda db, pid, uid: "owner" if pid == first else "viewer")
    assert get_editable_brand(first, db, principal).id == first
    with pytest.raises(HTTPException) as error:
        get_editable_brand(second, db, principal)
    assert error.value.status_code == 403
