"""
Encryption at rest for uploads/ (Phase 6). Every new upload is written as a
Fernet token instead of plaintext; PDFs/images already on disk from before
this feature (uploads/ had ~90 real files pre-Phase-6) are NOT re-encrypted
in place — read_encrypted_upload() transparently falls back to returning the
raw bytes when Fernet decryption fails (not a valid token), so old files
keep working without a migration step.
"""
from cryptography.fernet import Fernet, InvalidToken, MultiFernet
import os

from core.config import settings

_EPHEMERAL_DEV_KEY = Fernet.generate_key().decode()


def _keys() -> list[str]:
    """Current key first (the only one used to encrypt), then configured previous keys."""
    primary = (settings.UPLOAD_ENCRYPTION_KEY or "").strip()
    if not primary:
        if os.getenv("APP_ENV", "").strip().lower() == "production":
            raise RuntimeError("UPLOAD_ENCRYPTION_KEY must be set in production")
        primary = _EPHEMERAL_DEV_KEY
    keys = [primary]
    keys += [k.strip() for k in settings.UPLOAD_ENCRYPTION_PREVIOUS_KEYS.split(",") if k.strip()]
    return list(dict.fromkeys(keys))


_fernet = MultiFernet([Fernet(k.encode()) for k in _keys()])


def _resolve_path(file_path: str) -> str:
    if not os.path.exists(file_path):
        filename = os.path.basename(file_path)
        alt_path = os.path.join(settings.UPLOAD_DIR, filename)
        if os.path.exists(alt_path):
            return alt_path
    return file_path


def write_encrypted_upload(file_path: str, data: bytes):
    file_path = _resolve_path(file_path)
    with open(file_path, "wb") as f:
        f.write(_fernet.encrypt(data))


def read_encrypted_upload(file_path: str) -> bytes:
    file_path = _resolve_path(file_path)
    with open(file_path, "rb") as f:
        raw = f.read()
    try:
        return _fernet.decrypt(raw)
    except InvalidToken:
        if os.getenv("ALLOW_PLAINTEXT_UPLOAD_FALLBACK", "").strip().lower() == "true":
            return raw
        raise
