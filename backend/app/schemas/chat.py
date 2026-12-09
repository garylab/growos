from typing import Annotated, Literal
from urllib.parse import unquote, urlsplit, urlunsplit
from uuid import UUID

from pydantic import BaseModel, Field, StringConstraints


class ChatPageContext(BaseModel):
    url: str = Field(max_length=2048, pattern=r"^/brand/[^/?#]+(?:[/?#]|$)")
    title: str = Field(max_length=240)
    section: str | None = Field(default=None, max_length=240)
    scroll_percent: int = Field(ge=0, le=100)
    markdown: str | None = Field(default=None, max_length=12000)

    def source_path(self, brand_slug: str) -> str | None:
        """Source links in brand chat are relative to the active brand's workspace."""
        location = urlsplit(self.url)
        prefix = f"/brand/{brand_slug}"
        if location.path != prefix and not location.path.startswith(prefix + "/"):
            return None
        decoded = unquote(location.path)
        if "\\" in decoded or "//" in decoded or any(part in {".", ".."} for part in decoded.split("/")):
            return None
        return urlunsplit(("", "", location.path[len(prefix):] or "/overview", location.query, location.fragment))


class HistoryTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=8000)


class ChatQuestion(BaseModel):
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    conversation_id: UUID | None = None
    request_id: UUID | None = None
    history: list[HistoryTurn] = Field(default_factory=list, max_length=10)
    page_context: ChatPageContext | None = None
