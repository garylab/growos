from __future__ import annotations

import secrets
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import RedirectResponse
from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.adapters.base import ProviderError
from app.adapters.google_auth import LOGIN_SCOPE, build_auth_url, exchange_code, fetch_userinfo
from app.api.deps import Principal, get_principal, get_brand, require_admin
from app.core.config import get_settings
from app.core.db import get_db
from app.core.ratelimit import RateLimiter
from app.core.security import hash_password, hash_token, needs_rehash, new_session_token, verify_password
from app.models import GoogleLoginState, Brand, BrandMember, User, UserSession
from app.models.account import AccountMembership, INITIAL_ACCOUNT
from app.models.user import MEMBER_ROLES, ROLES, USER_ROLES, split_role, unified_role
from app.schemas.auth import (AccountSettings, LoginIn, MemberIn, MemberOut, PasswordChange, ProfileUpdate, RoleIn, SessionOut,
                              UserCreate, UserOut, UserUpdate)

router = APIRouter(tags=["auth"])
_login_limiter = RateLimiter(10)  # per client IP per minute — slows credential stuffing
GOOGLE_LOGIN_STATE_TTL = timedelta(minutes=15)


def _google_login_configured() -> bool:
    s = get_settings()
    return bool(s.google_oauth_client_id and s.google_oauth_client_secret)


def _google_login_redirect_uri() -> str:
    return f"{get_settings().public_base_url.rstrip('/')}/api/auth/google/callback"


def _issue_session(db: Session, user: User, request: Request) -> SessionOut:
    token = new_session_token()
    expires = datetime.now(UTC) + timedelta(days=get_settings().session_days)
    db.add(UserSession(token_hash=hash_token(token), user_id=user.id, expires_at=expires,
                       user_agent=(request.headers.get("user-agent") or "")[:300]))
    user.last_login_at = datetime.now(UTC)
    db.execute(delete(UserSession).where(UserSession.expires_at < datetime.now(UTC)))
    db.commit()
    db.refresh(user)
    return SessionOut(token=token, expires_at=expires, user=_user_out(user, "admin", owner=True))


@router.post("/auth/login", response_model=SessionOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    from app.api.deps import client_ip
    if not _login_limiter.allow(client_ip(request)):
        raise HTTPException(429, "Too many sign-in attempts. Wait a minute and try again.")
    user = db.scalar(select(User).where(func.lower(User.email) == body.email.lower()))
    # Always verify against something so a wrong email and a wrong password take the same time.
    if not verify_password(body.password, user.password_hash if user else None) or not user or not user.is_active:
        raise HTTPException(401, "Incorrect email or password")
    if needs_rehash(user.password_hash):
        user.password_hash = hash_password(body.password)
    return _issue_session(db, user, request)


# ------------------------------------------------------------------ Sign in with Google
@router.get("/auth/google/login")
def google_login_start(db: Session = Depends(get_db)):
    s = get_settings()
    if not _google_login_configured():
        raise HTTPException(404, "Google sign-in is not configured")
    db.execute(delete(GoogleLoginState).where(GoogleLoginState.expires_at < datetime.now(UTC)))
    state = secrets.token_urlsafe(24)
    db.add(GoogleLoginState(state=state, expires_at=datetime.now(UTC) + GOOGLE_LOGIN_STATE_TTL))
    db.commit()
    url = build_auth_url(s.google_oauth_client_id, _google_login_redirect_uri(), state, LOGIN_SCOPE,
                         access_type="online", prompt="select_account")
    return RedirectResponse(url=url, status_code=302)


@router.get("/auth/google/callback")
def google_login_callback(request: Request, state: str = Query(...), code: str | None = None,
                          error: str | None = None, db: Session = Depends(get_db)):
    expires_at = db.scalar(delete(GoogleLoginState).where(GoogleLoginState.state == state)
                           .returning(GoogleLoginState.expires_at))
    db.commit()
    if expires_at is None or expires_at < datetime.now(UTC):
        return RedirectResponse(url="/#gauth_error=expired", status_code=302)
    if error or not code:
        return RedirectResponse(url=f"/#gauth_error={error or 'access_denied'}", status_code=302)
    s = get_settings()
    try:
        tokens = exchange_code(s.google_oauth_client_id, s.google_oauth_client_secret, code, _google_login_redirect_uri())
        info = fetch_userinfo(tokens["access_token"])
    except (ProviderError, KeyError):
        return RedirectResponse(url="/#gauth_error=google", status_code=302)
    email = (info.get("email") or "").strip().lower()
    if not email or info.get("email_verified") is not True:
        return RedirectResponse(url="/#gauth_error=unverified", status_code=302)
    sub = info.get("sub")
    if not isinstance(sub, str) or not sub or len(sub) > 64:
        return RedirectResponse(url="/#gauth_error=google", status_code=302)

    by_email = select(User).where(func.lower(User.email) == email).with_for_update()
    user = db.scalar(by_email)
    if user is None:
        # Database uniqueness handles simultaneous first sign-ins. A Google-only login
        # has no password credential and receives the normal personal account UUID.
        db.execute(insert(User).values(email=email, google_sub=sub, name=(info.get("name") or "")[:200] or None,
                                       password_hash="!").on_conflict_do_nothing())
        user = db.scalar(by_email)
    if user is None or (user.google_sub and user.google_sub != sub):
        return RedirectResponse(url="/#gauth_error=mismatch", status_code=302)
    if not user.is_active:
        return RedirectResponse(url="/#gauth_error=disabled", status_code=302)
    if user.google_sub is None:
        user.google_sub = sub
        try:
            db.flush()
        except IntegrityError as exc:
            db.rollback()
            if getattr(exc.orig, "sqlstate", None) != "23505":
                raise
            return RedirectResponse(url="/#gauth_error=mismatch", status_code=302)
    session = _issue_session(db, user, request)  # commits google_sub too
    return RedirectResponse(url=f"/#gauth={session.token}", status_code=302)


@router.post("/auth/logout", status_code=204)
def logout(request: Request, db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    token = request.headers.get("x-auth-token") or request.headers.get("authorization", "").removeprefix("Bearer ").strip()
    if token:
        db.execute(delete(UserSession).where(UserSession.token_hash == hash_token(token)))
        db.commit()


def _user_out(user: User, role: str, active: bool = True, *, owner: bool = False) -> UserOut:
    return UserOut.model_validate(user).model_copy(update={"role": role, "is_active": user.is_active and active,
                                                    "is_account_owner": owner})


@router.get("/auth/accounts")
def accounts(db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    if not principal.user:
        return []
    user = principal.user
    def option(owner, role, own):
        return {"id": owner.personal_account_id, "email": owner.email, "name": owner.account_display_name,
                "role": role, "is_own": own, "can_provision_password": user.personal_account_id == INITIAL_ACCOUNT}
    guests = db.execute(select(User, AccountMembership.role).join(
        AccountMembership, AccountMembership.account_id == User.personal_account_id
    ).where(AccountMembership.user_id == user.id, AccountMembership.is_active).order_by(User.email))
    return [option(user, "admin", True), *(option(owner, role, False) for owner, role in guests)]


def _account_owner(db: Session, principal: Principal) -> User:
    owner = db.scalar(select(User).where(User.personal_account_id == principal.account_id))
    if owner is None:
        raise HTTPException(404, "Account has no owner yet")
    return owner


@router.get("/account")
def account_settings(db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    owner = _account_owner(db, principal)
    return {"display_name": owner.account_display_name or owner.email}


@router.patch("/account", response_model=AccountSettings)
def update_account_settings(body: AccountSettings, db: Session = Depends(get_db), principal: Principal = Depends(require_admin)):
    owner = _account_owner(db, principal)
    owner.account_display_name = body.display_name
    db.commit()
    return body


@router.get("/auth/me", response_model=UserOut)
def me(principal: Principal = Depends(get_principal)):
    if principal.user is None:
        raise HTTPException(400, "Signed in with the system token, which is not a user account")
    return _user_out(principal.user, principal.account_role or "admin")


@router.patch("/auth/me", response_model=UserOut)
def update_me(body: ProfileUpdate, db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    """Self-service profile edit. Changing role, email or active status still requires an administrator."""
    if principal.user is None:
        raise HTTPException(400, "Signed in with the system token, which is not a user account")
    data = body.model_dump(exclude_unset=True)
    if "name" in data:
        principal.user.name = (data["name"] or "").strip() or None
    db.commit()
    db.refresh(principal.user)
    return _user_out(principal.user, principal.account_role or "admin")


@router.post("/auth/password", status_code=204)
def change_password(body: PasswordChange, db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    if principal.user is None:
        raise HTTPException(400, "System token has no password")
    if not verify_password(body.current_password, principal.user.password_hash):
        raise HTTPException(400, "Current password is incorrect")
    principal.user.password_hash = hash_password(body.new_password)
    principal.user.must_change_password = False
    # Sign out other sessions after a password change.
    db.execute(delete(UserSession).where(UserSession.user_id == principal.user.id))
    db.commit()


# ------------------------------------------------------------------ admin: users
@router.get("/users", response_model=list[UserOut])
def list_users(db: Session = Depends(get_db), principal: Principal = Depends(require_admin)):
    account = principal.account_id
    rows = db.execute(select(User, AccountMembership).outerjoin(AccountMembership, and_(
        AccountMembership.user_id == User.id, AccountMembership.account_id == account
    )).where(or_(User.personal_account_id == account, AccountMembership.user_id.is_not(None))).order_by(User.created_at))
    return [_user_out(user, member.role, member.is_active) if member else _user_out(user, "admin", owner=True)
            for user, member in rows]


@router.post("/users", response_model=UserOut, status_code=201)
def create_user(body: UserCreate, db: Session = Depends(get_db), principal: Principal = Depends(require_admin)):
    if body.role in MEMBER_ROLES:          # unified role: owner/editor/viewer implies a non-admin account
        account_role, brand_role = "member", body.role
    elif body.role in USER_ROLES:
        account_role, brand_role = body.role, body.brand_role
    else:
        raise HTTPException(400, f"role must be one of {ROLES}")
    if brand_role not in MEMBER_ROLES:
        raise HTTPException(400, f"brand_role must be one of {MEMBER_ROLES}")
    assignments = {pid: brand_role for pid in body.brand_ids}
    for assignment in body.brand_assignments:
        if assignment.role not in MEMBER_ROLES:
            raise HTTPException(400, f"Brand role must be one of {MEMBER_ROLES}")
        if assignment.brand_id in assignments:
            raise HTTPException(400, "Each brand can only be assigned once")
        assignments[assignment.brand_id] = assignment.role
    for pid in assignments:
        if db.get(Brand, pid) is None:
            raise HTTPException(404, "Brand not found")
    account = principal.account_id or INITIAL_ACCOUNT
    user = db.scalar(select(User).where(func.lower(User.email) == body.email.lower()))
    if user is None:
        # Only the installation owner provisions password logins. Other accounts can add existing
        # people or onboard a new email through verified Google sign-in.
        provision = principal.is_system or (principal.user and principal.user.personal_account_id == INITIAL_ACCOUNT)
        if not provision and not _google_login_configured():
            raise HTTPException(400, "This email needs a GrowOS login first. Contact the installation administrator.")
        if provision and not body.password and not _google_login_configured():
            raise HTTPException(400, "Enter a temporary password for this new login.")
        password = body.password if provision else None
        user = User(email=body.email.lower(), name=body.name, password_hash=hash_password(password or secrets.token_urlsafe(32)),
                    role="member", must_change_password=bool(password and body.must_change_password))
        if principal.is_system and not db.scalar(select(User.id).where(User.personal_account_id == INITIAL_ACCOUNT)):
            user.personal_account_id = INITIAL_ACCOUNT
        db.add(user)
        db.flush()
    elif user.personal_account_id == account or db.get(AccountMembership, (account, user.id)):
        raise HTTPException(409, "This person already belongs to this account")
    if user.personal_account_id != account:
        db.add(AccountMembership(account_id=account, user_id=user.id, role=account_role))
    else:
        account_role = "admin"
    for pid, assigned_role in assignments.items():
        db.add(BrandMember(brand_id=pid, user_id=user.id, role=assigned_role))
    db.commit()
    db.refresh(user)
    return _user_out(user, account_role)


@router.patch("/users/{user_id}", response_model=UserOut)
def update_user(user_id: uuid.UUID, body: UserUpdate, db: Session = Depends(get_db), principal: Principal = Depends(require_admin)):
    member = db.get(AccountMembership, (principal.account_id, user_id))
    if not member:
        raise HTTPException(400, "Only invited members can be updated")
    data = body.model_dump(exclude_unset=True)
    if data.keys() - {"role", "is_active"}:
        raise HTTPException(400, "Members manage their own login and profile")
    if "role" in data and data["role"] not in USER_ROLES:
        raise HTTPException(400, "Invalid account role")
    for key, value in data.items():
        setattr(member, key, value)
    db.commit()
    return _user_out(db.get(User, user_id), member.role, member.is_active)


@router.delete("/users/{user_id}", status_code=204)
def delete_user(user_id: uuid.UUID, db: Session = Depends(get_db), principal: Principal = Depends(require_admin)):
    _remove_membership(db, principal.account_id, user_id)


@router.delete("/auth/accounts/{account_id}/membership", status_code=204)
def leave_account(account_id: uuid.UUID, db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    if principal.user is None:
        raise HTTPException(403, "Sign in to leave an account")
    if account_id == principal.user.personal_account_id:
        raise HTTPException(400, "You own this account")
    _remove_membership(db, account_id, principal.user.id)


def _remove_membership(db: Session, account_id: uuid.UUID, user_id: uuid.UUID):
    member = db.get(AccountMembership, (account_id, user_id), with_for_update=True)
    if member is None:
        raise HTTPException(404, "Account membership not found")
    # The switcher can target a joined account other than the one currently open.
    brands = Brand.__table__.c
    db.execute(delete(BrandMember).where(BrandMember.user_id == user_id,
        BrandMember.brand_id.in_(select(brands.id).where(brands.account_id == account_id))))
    db.delete(member)
    db.commit()


def _brand_user(db, brand, user_id):
    user = db.get(User, user_id)
    if user and user.personal_account_id == brand.account_id:
        return user, "admin"
    member = db.get(AccountMembership, (brand.account_id, user_id), with_for_update=True)
    if not user or not member or not member.is_active:
        raise HTTPException(404, "Member not found in this account")
    return user, member.role


# ------------------------------------------------------------------ brand membership
@router.get("/brands/{brand_id}/members", response_model=list[MemberOut])
def list_members(brand: Brand = Depends(get_brand), db: Session = Depends(get_db)):
    rows = db.execute(select(BrandMember, User, AccountMembership).join(User, User.id == BrandMember.user_id)
                      .outerjoin(AccountMembership, and_(AccountMembership.user_id == User.id,
                                                        AccountMembership.account_id == brand.account_id))
                      .where(BrandMember.brand_id == brand.id).order_by(User.email))
    result = []
    for m, u, membership in rows:
        owner = u.personal_account_id == brand.account_id
        if not owner and membership is None:
            continue
        role = "admin" if owner else membership.role
        result.append(MemberOut(user_id=u.id, email=u.email, name=u.name, role=m.role, user_role=role,
                                effective_role=unified_role(role, m.role), is_active=u.is_active and
                                (owner or membership.is_active), added_at=m.created_at))
    return result


@router.post("/brands/{brand_id}/members", response_model=MemberOut, status_code=201)
def add_member(body: MemberIn, brand: Brand = Depends(get_brand), db: Session = Depends(get_db),
               principal: Principal = Depends(get_principal)):
    from app.api.deps import member_role
    if not (principal.is_admin or member_role(db, brand.id, principal.id) == "owner"):
        raise HTTPException(403, "Only an administrator or the brand owner can add members")
    if body.role not in MEMBER_ROLES:
        raise HTTPException(400, f"role must be one of {MEMBER_ROLES}")
    user, role = _brand_user(db, brand, body.user_id)
    existing = db.scalar(select(BrandMember).where(BrandMember.brand_id == brand.id, BrandMember.user_id == user.id))
    if existing:
        existing.role = body.role
        member = existing
    else:
        member = BrandMember(brand_id=brand.id, user_id=user.id, role=body.role)
        db.add(member)
    db.commit()
    db.refresh(member)
    return MemberOut(user_id=user.id, email=user.email, name=user.name, role=member.role, user_role=role,
                     effective_role=unified_role(role, member.role), is_active=user.is_active,
                     added_at=member.created_at)


@router.put("/brands/{brand_id}/members/{user_id}/role", response_model=MemberOut)
def set_member_role(user_id: uuid.UUID, body: RoleIn, brand: Brand = Depends(get_brand),
                    db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    """Set a person's role on this brand without changing their account-level permissions."""
    from app.api.deps import member_role
    if body.role not in MEMBER_ROLES:
        raise HTTPException(400, f"role must be one of {MEMBER_ROLES}")
    user, role = _brand_user(db, brand, user_id)
    if principal.user is not None and principal.user.id == user.id:
        raise HTTPException(400, "You cannot change your own role")
    is_owner = bool(principal.id) and member_role(db, brand.id, principal.id) == "owner"
    if not (principal.is_admin or is_owner):
        raise HTTPException(403, "Only an administrator or the brand owner can change roles")
    member = db.scalar(select(BrandMember).where(BrandMember.brand_id == brand.id,
                                                   BrandMember.user_id == user.id))
    if member is None:
        member = BrandMember(brand_id=brand.id, user_id=user.id, role=body.role)
        db.add(member)
    else:
        member.role = body.role
    db.commit()
    db.refresh(member)
    db.refresh(user)
    return MemberOut(user_id=user.id, email=user.email, name=user.name, role=member.role, user_role=role,
                     effective_role=unified_role(role, member.role), is_active=user.is_active,
                     added_at=member.created_at)


@router.delete("/brands/{brand_id}/members/{user_id}", status_code=204)
def remove_member(user_id: uuid.UUID, brand: Brand = Depends(get_brand), db: Session = Depends(get_db),
                  principal: Principal = Depends(get_principal)):
    from app.api.deps import member_role
    if not (principal.is_admin or member_role(db, brand.id, principal.id) == "owner"):
        raise HTTPException(403, "Only an administrator or the brand owner can remove members")
    db.execute(delete(BrandMember).where(BrandMember.brand_id == brand.id, BrandMember.user_id == user_id))
    db.commit()
