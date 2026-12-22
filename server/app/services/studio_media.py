"""Private generated assets for the Amazon image studio."""
from __future__ import annotations

import base64
import hashlib
import io
import os
import tempfile
from pathlib import Path

from PIL import Image, ImageOps

from app.core.config import settings


MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 24_000_000
FORMATS = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp"}


def studio_root() -> Path:
    return settings.data_dir / "amazon-studio-media"


def image_bytes(encoded: str) -> bytes:
    if encoded.startswith("data:"):
        prefix, separator, encoded = encoded.partition(",")
        if not separator or prefix not in {"data:image/png;base64", "data:image/jpeg;base64", "data:image/webp;base64"}:
            raise ValueError("Unsupported data URL")
    if len(encoded) > (MAX_IMAGE_BYTES + 2) // 3 * 4:
        raise ValueError("Image is too large")
    return base64.b64decode(encoded, validate=True)


def _atomic_write(path: Path, write) -> None:
    if path.is_file():
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            write(stream)
            stream.close()
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)


def _open_image(data: bytes) -> Image.Image:
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise ValueError("Image is too large")
    image = Image.open(io.BytesIO(data), formats=list(FORMATS))
    if image.width * image.height > MAX_PIXELS:
        image.close()
        raise ValueError("Image dimensions are too large")
    return image


def _thumbnail(image: Image.Image, path: Path) -> None:
    if path.is_file():
        return
    upright = ImageOps.exif_transpose(image)
    height = max(1, round(upright.height * 512 / upright.width))
    if height * 512 > MAX_PIXELS:
        raise ValueError("Thumbnail dimensions are too large")
    thumb = upright.convert("RGBA" if "A" in upright.getbands() or "transparency" in upright.info else "RGB")
    thumb = thumb.resize((512, height), Image.Resampling.LANCZOS)
    _atomic_write(path, lambda stream: thumb.save(stream, "WEBP", quality=80))


def store_generated(owner: str, data: bytes, exact_size: str = "") -> dict:
    """Keep the provider bytes unless the existing exact-size contract requires resizing."""
    if exact_size:
        with _open_image(data) as source:
            dimensions = tuple(map(int, exact_size.split("x")))
            if source.size != dimensions:
                image = ImageOps.pad(ImageOps.exif_transpose(source).convert("RGB"), dimensions,
                                     method=Image.Resampling.LANCZOS, color="white")
                stream = io.BytesIO()
                image.save(stream, "PNG")
                data = stream.getvalue()

    with _open_image(data) as image:
        digest = hashlib.sha256(data).hexdigest()
        extension = FORMATS[image.format]
        name = f"{digest}.{extension}"
        folder = studio_root() / owner / "images"
        _thumbnail(image, folder / f"{name}.thumb.webp")
        _atomic_write(folder / name, lambda stream: stream.write(data))
        prefix = f"/api/amazon-image-studio/media/{owner}/{name}"
        return {"url": prefix, "thumbnail_url": f"{prefix}/thumbnail", "width": image.width, "height": image.height}


def cached_thumbnail(original: Path) -> Path:
    """Generate a missing derivative without modifying the original."""
    target = original.with_name(f"{original.name}.thumb.webp")
    if not target.is_file():
        if original.stat().st_size > MAX_IMAGE_BYTES:
            raise ValueError("Image is too large")
        with _open_image(original.read_bytes()) as image:
            _thumbnail(image, target)
    return target
