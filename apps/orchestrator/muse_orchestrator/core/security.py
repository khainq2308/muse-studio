from __future__ import annotations

import base64
import hashlib
import hmac

from cryptography.fernet import Fernet, InvalidToken
from fastapi import Header, HTTPException, status

from muse_orchestrator.core.config import _DEV_ENVIRONMENTS, settings


class SecretVault:
    def __init__(self, master_key: str) -> None:
        digest = hashlib.sha256(master_key.encode("utf-8")).digest()
        fernet_key = base64.urlsafe_b64encode(digest)
        self._fernet = Fernet(fernet_key)

    def encrypt(self, plaintext: str | None) -> str | None:
        if not plaintext:
            return None
        return self._fernet.encrypt(plaintext.encode("utf-8")).decode("utf-8")

    def decrypt(self, ciphertext: str | None) -> str | None:
        if not ciphertext:
            return None
        try:
            return self._fernet.decrypt(ciphertext.encode("utf-8")).decode("utf-8")
        except InvalidToken as exc:
            raise ValueError("Không thể giải mã secret.") from exc

    @staticmethod
    def mask(secret: str | None) -> str:
        if not secret:
            return "[NOT_SET]"
        return "********"


vault = SecretVault(settings.secret_encryption_key)


def admin_token_required() -> bool:
    """Whether product routes need ``X-Studio-Admin-Token``; mirrors ``verify_single_admin``.

    A configured token is always enforced; with no token, only development environments let
    requests through (anywhere else every product route answers 503). Public, non-secret.
    """
    if settings.studio_admin_token:
        return True
    return settings.environment.strip().lower() not in _DEV_ENVIRONMENTS


async def verify_single_admin(x_studio_admin_token: str | None = Header(default=None)) -> str:
    expected = settings.studio_admin_token
    if expected:
        # Compare bytes: hmac.compare_digest raises TypeError for non-ASCII str input,
        # which would turn a bad header into a 500 instead of a 401.
        if not x_studio_admin_token or not hmac.compare_digest(
            x_studio_admin_token.encode("utf-8", "surrogateescape"),
            expected.encode("utf-8", "surrogateescape"),
        ):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid X-Studio-Admin-Token.",
            )
    elif settings.environment.strip().lower() not in _DEV_ENVIRONMENTS:
        # Defensive runtime guard in addition to Settings validation.
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Admin authentication is not configured.",
        )
    return "admin_operator"
