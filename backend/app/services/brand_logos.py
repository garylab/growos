"""Decode and resize uploaded logos before storing or serving them."""
from io import BytesIO
import logging
import warnings
from urllib.parse import urljoin

import httpx
from selectolax.parser import HTMLParser

from app.core.safe_http import safe_get

from PIL import Image, ImageOps, UnidentifiedImageError

MAX_LOGO_BYTES = 2 * 1024 * 1024
MAX_LOGO_PIXELS = 16_000_000


class InvalidLogo(ValueError):
    pass


def normalize_logo(content: bytes, *, favicon: bool = False) -> bytes:
    if not content or len(content) > MAX_LOGO_BYTES:
        raise InvalidLogo("Choose an image no larger than 2 MB.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(content), formats=["PNG", "JPEG", "WEBP", "ICO"] if favicon else ["PNG", "JPEG", "WEBP"]) as image:
                if image.width * image.height > MAX_LOGO_PIXELS:
                    raise InvalidLogo("The image is too large. Use a logo with at most 16 million pixels.")
                image.load()
                normalized = ImageOps.exif_transpose(image).convert("RGBA")
                normalized.thumbnail((512, 512), Image.Resampling.LANCZOS)
                normalized.info.clear()
                output = BytesIO()
                normalized.save(output, format="PNG")
                return output.getvalue()
    except InvalidLogo:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise InvalidLogo("Choose a valid PNG, JPG or WebP image.") from exc


def fetch_favicon(website: str) -> bytes | None:
    """Try declared icons, then the conventional icon at the site root."""
    candidates = []
    try:
        page = safe_get(website, max_bytes=512 * 1024, timeout=3, max_redirects=3)
        website = page.final_url
        if page.status_code == 200:
            tree = HTMLParser(page.text)
            base = tree.css_first("base[href]")
            base_url = urljoin(website, base.attributes["href"]) if base else website
            for link in tree.css("link[rel][href]"):
                rel = (link.attributes["rel"] or "").lower().split()
                href = link.attributes["href"]
                if href and ("icon" in rel or "apple-touch-icon" in rel):
                    candidate = urljoin(base_url, href)
                    if candidate not in candidates:
                        candidates.append(candidate)
                    if len(candidates) == 2:
                        break
    except (ValueError, httpx.HTTPError, OSError):
        pass

    candidates.append(urljoin(website, "/favicon.ico"))
    for url in dict.fromkeys(candidates):
        try:
            response = safe_get(url, max_bytes=MAX_LOGO_BYTES, timeout=3, max_redirects=3)
            if response.status_code == 200:
                return normalize_logo(response.content, favicon=True)
        except Exception:
            # A remote site or malformed icon must never prevent brand creation.
            logging.getLogger(__name__).debug("Favicon unavailable", exc_info=True)
    return None
