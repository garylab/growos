from datetime import UTC, datetime
from io import BytesIO
from unittest.mock import MagicMock
import uuid

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from PIL import Image
import pytest

from app.api.deps import Principal, get_principal
from app.api.routes.brands import router
from app.core.db import get_db
from app.models import Brand, User
from app.services.brand_logos import InvalidLogo, MAX_LOGO_BYTES, normalize_logo


def image_bytes(format="PNG", size=(80, 40)):
    image = Image.new("RGBA" if format == "PNG" else "RGB", size, "red")
    output = BytesIO()
    image.save(output, format=format)
    return output.getvalue()


@pytest.mark.parametrize("format", ["PNG", "JPEG", "WEBP"])
def test_supported_images_become_bounded_pngs(format):
    output = normalize_logo(image_bytes(format, (1200, 600)))
    with Image.open(BytesIO(output)) as image:
        assert image.format == "PNG"
        assert image.size == (512, 256)


def test_transparency_is_preserved():
    source = Image.new("RGBA", (20, 20), (255, 0, 0, 0))
    buffer = BytesIO()
    source.save(buffer, format="PNG")
    with Image.open(BytesIO(normalize_logo(buffer.getvalue()))) as result:
        assert result.getpixel((0, 0))[3] == 0


@pytest.mark.parametrize("content", [b"", b"not an image", b"<svg><script>alert(1)</script></svg>", b"\x89PNG\r\n\x1a\ninvalid"])
def test_invalid_content_is_rejected(content):
    with pytest.raises(InvalidLogo):
        normalize_logo(content)


def test_oversized_dimensions_are_rejected_before_decoding():
    with pytest.raises(InvalidLogo, match="16 million"):
        normalize_logo(image_bytes(size=(4001, 4000)))


@pytest.fixture
def logo_api():
    brand = Brand(id=uuid.uuid4(), name="Acme", slug="acme", brand_name="Acme", brand_aliases=[],
                      default_language="en", default_country="US", settings={},
                      created_at=datetime.now(UTC), updated_at=datetime.now(UTC))
    db = MagicMock()
    actor = {"role": None}
    db.get.side_effect = lambda model, key: brand if model is Brand and key == brand.id else None
    db.scalar.side_effect = lambda _: actor["role"]

    def principal(request: Request):
        role = request.headers.get("x-auth-token")
        if not role:
            raise HTTPException(401)
        actor["role"] = role if role in ("owner", "editor", "viewer") else None
        return Principal(is_system=role == "admin", user=User(id=uuid.uuid4(), role="member"))

    app = FastAPI()
    app.include_router(router, prefix="/api", dependencies=[Depends(get_principal)])
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_principal] = principal
    with TestClient(app) as client:
        yield client, brand, db


def test_upload_read_replace_and_remove(logo_api):
    client, brand, db = logo_api
    url = f"/api/brands/{brand.id}/logo"
    headers = {"x-auth-token": "editor"}
    response = client.put(url, files={"file": ("logo.png", image_bytes(), "image/png")}, headers=headers)
    assert response.status_code == 200
    first_version = response.json()["logo_version"]
    assert first_version and "logo_data" not in response.json()
    stored = client.get(url, headers={"x-auth-token": "viewer"})
    assert stored.status_code == 200
    assert stored.headers["content-type"] == "image/png"
    assert stored.headers["cache-control"] == "private, no-store"
    assert stored.content == brand.logo_data
    replacement = client.put(url, files={"file": ("different.jpg", image_bytes("JPEG"), "image/jpeg")}, headers=headers)
    assert replacement.status_code == 200
    assert replacement.json()["logo_version"] != first_version
    removed = client.delete(url, headers=headers)
    assert removed.status_code == 200 and removed.json()["logo_version"] is None
    assert brand.logo_data is None
    assert client.get(url, headers=headers).status_code == 404


def test_invalid_or_oversized_upload_preserves_existing_logo(logo_api):
    client, brand, db = logo_api
    brand.logo_data, brand.logo_version = b"existing", "existing-version"
    url = f"/api/brands/{brand.id}/logo"
    for content, code in [(b"not png", 400), (b"x" * (MAX_LOGO_BYTES + 1), 413)]:
        response = client.put(url, files={"file": ("fake.png", content, "image/png")}, headers={"x-auth-token": "owner"})
        assert response.status_code == code
        assert brand.logo_data == b"existing" and brand.logo_version == "existing-version"
    db.commit.assert_not_called()


@pytest.mark.parametrize("role,code", [("viewer", 403), ("outsider", 403), (None, 401)])
def test_logo_writes_enforce_brand_permissions(logo_api, role, code):
    client, brand, db = logo_api
    url = f"/api/brands/{brand.id}/logo"
    headers = {"x-auth-token": role} if role else {}
    assert client.put(url, files={"file": ("logo.png", image_bytes(), "image/png")}, headers=headers).status_code == code
    assert client.delete(url, headers=headers).status_code == code
    db.commit.assert_not_called()


@pytest.mark.parametrize("role,code", [("outsider", 403), (None, 401)])
def test_logo_reads_enforce_brand_permissions(logo_api, role, code):
    client, brand, _ = logo_api
    brand.logo_version, brand.logo_data = "version", image_bytes()
    headers = {"x-auth-token": role} if role else {}
    assert client.get(f"/api/brands/{brand.id}/logo", headers=headers).status_code == code


@pytest.mark.parametrize("declared", [True, False])
def test_favicon_import(monkeypatch, declared):
    from app.core.safe_http import SafeResponse
    from app.services.brand_logos import fetch_favicon

    website = "https://example.com/"
    icon = website + ("assets/brand.ico" if declared else "favicon.ico")
    html = b'<link rel="shortcut icon" href="assets/brand.ico">' if declared else b"<html></html>"
    responses = {website: html, icon: image_bytes("ICO", (32, 32))}

    def get(url, **kwargs):
        return SafeResponse(url, url, 200, {}, responses[url])

    monkeypatch.setattr("app.services.brand_logos.safe_get", get)
    with Image.open(BytesIO(fetch_favicon(website))) as logo:
        assert logo.format == "PNG"
        assert logo.size == (32, 32)
