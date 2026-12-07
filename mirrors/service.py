from aiogram import Bot

from config import MIRROR_WEBHOOK_BASE_URL
from mirrors.security import hash_webhook_secret, new_webhook_secret


async def inspect_bot_token(token: str) -> dict:
    """Validate a token through Telegram getMe without persisting or logging it."""
    client = Bot(token=token)
    try:
        me = await client.get_me()
        if not me.is_bot or not me.username:
            raise ValueError("Telegram account is not a valid bot")
        return {"bot_id": int(me.id), "username": me.username, "first_name": me.first_name or ""}
    finally:
        await client.session.close()


async def configure_webhook(token: str, mirror_id: int) -> tuple[str, str]:
    """Register and verify a dedicated webhook; returns raw secret and its hash."""
    if not MIRROR_WEBHOOK_BASE_URL.startswith("https://"):
        raise RuntimeError("MIRROR_WEBHOOK_BASE_URL must be a public HTTPS URL")
    secret = new_webhook_secret()
    url = f"{MIRROR_WEBHOOK_BASE_URL}/api/telegram/webhook/{mirror_id}"
    client = Bot(token=token)
    try:
        await client.set_webhook(
            url=url,
            secret_token=secret,
            allowed_updates=["message", "callback_query"],
            drop_pending_updates=False,
        )
        info = await client.get_webhook_info()
        if info.url != url or info.has_custom_certificate:
            raise RuntimeError("Telegram webhook verification failed")
        return secret, hash_webhook_secret(secret)
    finally:
        await client.session.close()


async def remove_webhook(token: str) -> None:
    client = Bot(token=token)
    try:
        await client.delete_webhook(drop_pending_updates=False)
    finally:
        await client.session.close()
