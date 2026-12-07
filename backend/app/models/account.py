"""Account ownership is independent of a person's memberships in other accounts."""
import uuid

from sqlalchemy import Boolean, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base

INITIAL_ACCOUNT = uuid.UUID("00000000-0000-0000-0000-000000000001")


class AccountMembership(Base):
    __tablename__ = "account_memberships"
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.personal_account_id"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    role: Mapped[str] = mapped_column(String(20), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
