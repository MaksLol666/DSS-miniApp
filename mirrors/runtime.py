import asyncio
import logging
from dataclasses import dataclass, field

from aiogram import Bot
from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup, WebAppInfo
from sqlalchemy import select

from config import MINIAPP_URL
from database.db import SessionLocal
from database.models import Mirror, MirrorOwner
from mirrors.security import decrypt_bot_token
from bot import build_mirror_dispatcher, feed_mirror_update, _premium_entities

log = logging.getLogger("dss.mirrors.runtime")


@dataclass
class MirrorRuntime:
    bot: Bot
    dispatcher: object
    owner_id: int
    miniapp_url: str
    flow: dict = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


_runtimes: dict[int, MirrorRuntime] = {}
_runtime_guard = asyncio.Lock()


async def _load_runtime_data(mirror_id: int) -> tuple[str, int]:
    async with SessionLocal() as session:
        mirror = await session.get(Mirror, mirror_id)
        if mirror is None or mirror.status != "active":
            raise RuntimeError("Mirror is not active")
        owner_id = await session.scalar(
            select(MirrorOwner.user_id)
            .where(MirrorOwner.mirror_id == mirror_id, MirrorOwner.role == "owner")
            .limit(1)
        )
        if owner_id is None:
            raise RuntimeError("Mirror owner is not configured")
        return decrypt_bot_token(mirror.token_encrypted), int(owner_id)


async def get_mirror_runtime(mirror_id: int) -> MirrorRuntime:
    cached = _runtimes.get(mirror_id)
    if cached is not None:
        return cached
    async with _runtime_guard:
        cached = _runtimes.get(mirror_id)
        if cached is not None:
            return cached
        token, owner_id = await _load_runtime_data(mirror_id)
        client = Bot(token=token)
        miniapp_url = f"{MINIAPP_URL.rstrip(chr(47))}/m/{mirror_id}"
        runtime = MirrorRuntime(
            bot=client,
            dispatcher=build_mirror_dispatcher(),
            owner_id=owner_id,
            miniapp_url=miniapp_url,
        )
        _runtimes[mirror_id] = runtime
        return runtime


async def handle_mirror_update(mirror_id: int, payload: dict) -> None:
    runtime = await get_mirror_runtime(mirror_id)
    async with runtime.lock:
        await feed_mirror_update(
            runtime.dispatcher,
            runtime.bot,
            payload,
            runtime.owner_id,
            runtime.miniapp_url,
            runtime.flow,
            mirror_id,
        )


async def send_mirror_message(mirror_id: int, user_id: int, message: str) -> bool:
    runtime = await get_mirror_runtime(mirror_id)
    try:
        await runtime.bot.send_message(
            user_id,
            message,
            entities=_premium_entities(message),
            disable_web_page_preview=True,
        )
        return True
    except Exception:
        log.warning("Could not send mirror notification mirror_id=%s recipient_id=%s", mirror_id, user_id)
        return False


async def send_mirror_admin(mirror_id: int, message: str, order_id: int | None = None) -> bool:
    runtime = await get_mirror_runtime(mirror_id)
    keyboard = None
    if order_id:
        keyboard = InlineKeyboardMarkup(inline_keyboard=[
            [
                InlineKeyboardButton(text="📦 Начать сборку", callback_data=f"order:approve:{order_id}"),
                InlineKeyboardButton(text="❌ Отклонить", callback_data=f"order:reject:{order_id}"),
            ],
            [InlineKeyboardButton(
                text="Открыть магазин",
                icon_custom_emoji_id="5193065010795911968",
                style="success",
                web_app=WebAppInfo(url=runtime.miniapp_url),
            )],
        ])
    try:
        await runtime.bot.send_message(
            runtime.owner_id,
            message,
            entities=_premium_entities(message),
            reply_markup=keyboard,
            disable_web_page_preview=True,
        )
        return True
    except Exception:
        log.warning("Could not notify mirror owner mirror_id=%s", mirror_id)
        return False


async def shutdown_mirror_runtime(mirror_id: int) -> None:
    async with _runtime_guard:
        runtime = _runtimes.pop(mirror_id, None)
    if runtime is not None:
        await runtime.bot.session.close()


async def shutdown_all_mirror_runtimes() -> None:
    for mirror_id in list(_runtimes):
        await shutdown_mirror_runtime(mirror_id)
