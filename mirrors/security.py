import hashlib
import hmac
import secrets

from cryptography.fernet import Fernet, InvalidToken

from config import MIRROR_ENCRYPTION_KEY


def _fernet() -> Fernet:
    key = MIRROR_ENCRYPTION_KEY
    if not key:
        raise RuntimeError("MIRROR_ENCRYPTION_KEY is not configured")
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, UnicodeEncodeError) as exc:
        raise RuntimeError("MIRROR_ENCRYPTION_KEY must be a valid Fernet key") from exc


def encrypt_bot_token(token: str) -> str:
    if not token or len(token) > 256:
        raise ValueError("Invalid Telegram bot token")
    return _fernet().encrypt(token.encode("utf-8")).decode("ascii")


def decrypt_bot_token(ciphertext: str) -> str:
    try:
        return _fernet().decrypt(ciphertext.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError, UnicodeEncodeError) as exc:
        raise RuntimeError("Unable to decrypt mirror bot token") from exc


def new_webhook_secret() -> str:
    return secrets.token_urlsafe(40).replace(".", "_")


def hash_webhook_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def verify_webhook_secret(secret: str, expected_hash: str | None) -> bool:
    if not secret or not expected_hash:
        return False
    return hmac.compare_digest(hash_webhook_secret(secret), expected_hash)
