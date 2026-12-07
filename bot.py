import asyncio
import logging
import json
import re
import math
import secrets
from contextvars import ContextVar
from pathlib import Path
from datetime import datetime

from aiogram import Bot, Dispatcher, F
from aiogram.exceptions import TelegramForbiddenError, TelegramNetworkError, TelegramServerError
from aiogram.filters import Command, CommandStart
from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup, Message, MessageEntity, WebAppInfo, CallbackQuery, FSInputFile, Update

from sqlalchemy import delete, func, select, update

from config import ADMIN_ID, BOT_TOKEN, DELIVERY_PRICE, MINIAPP_URL, REVIEWS_CHANNEL_ID
from database.db import SessionLocal
from database.models import User, Product, Category, Order, OrderItem, Promocode, CartPromo, Review, SupportTicket, SupportMessage, Mirror
from image_utils import optimize_product_image

log = logging.getLogger("dss.bot")
BOT_USERNAME: str | None = None
_bot: Bot | None = None
ADMIN_FLOW: dict[int, dict] = {}

_ACTIVE_BOT: ContextVar[Bot | None] = ContextVar("dss_active_bot", default=None)
_ACTIVE_ADMIN_ID: ContextVar[int | None] = ContextVar("dss_active_admin_id", default=None)
_ACTIVE_ADMIN_FLOW: ContextVar[dict | None] = ContextVar("dss_active_admin_flow", default=None)
_ACTIVE_MINIAPP_URL: ContextVar[str | None] = ContextVar("dss_active_miniapp_url", default=None)
_ACTIVE_MIRROR_ID: ContextVar[int | None] = ContextVar("dss_active_mirror_id", default=None)


def _current_bot() -> Bot | None:
    contextual = _ACTIVE_BOT.get()
    return contextual if contextual is not None else _bot


def _current_admin_id() -> int:
    contextual = _ACTIVE_ADMIN_ID.get()
    return contextual if contextual is not None else ADMIN_ID


def _current_admin_flow() -> dict[int, dict]:
    contextual = _ACTIVE_ADMIN_FLOW.get()
    return contextual if contextual is not None else ADMIN_FLOW


def _current_miniapp_url() -> str:
    contextual = _ACTIVE_MINIAPP_URL.get()
    return contextual if contextual else MINIAPP_URL


def _current_mirror_id() -> int | None:
    return _ACTIVE_MIRROR_ID.get()

PREMIUM_EMOJI_IDS = {
    "💨": "5454232261144616726",
    "🛍️": "5193065010795911968",
    "📦": "5258134813302332906",
    "💜": "5271752698604066051",
    "🎯": "5350460637182993292",
    "⭐": "5438496463044752972",
    "👤": "5258011929993026890",
    "💬": "5443038326535759644",
}


def _premium_entities(text: str) -> list[MessageEntity]:
    """Build Telegram custom-emoji entities using UTF-16 offsets."""
    entities = []
    for emoji, custom_emoji_id in PREMIUM_EMOJI_IDS.items():
        start = 0
        while True:
            index = text.find(emoji, start)
            if index < 0:
                break
            offset = len(text[:index].encode("utf-16-le")) // 2
            length = len(emoji.encode("utf-16-le")) // 2
            entities.append(MessageEntity(
                type="custom_emoji",
                offset=offset,
                length=length,
                custom_emoji_id=custom_emoji_id,
            ))
            start = index + len(emoji)
    return sorted(entities, key=lambda entity: entity.offset)


async def answer_with_premium(message: Message, text: str, **kwargs):
    """Send a regular bot reply with Premium Emoji entities where mapped."""
    entities = _premium_entities(text)
    if entities and "entities" not in kwargs:
        kwargs["entities"] = entities
    return await message.answer(text, **kwargs)




def _shop_keyboard() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text="Открыть магазин", icon_custom_emoji_id="5193065010795911968", style="success", web_app=WebAppInfo(url=_current_miniapp_url()))]
    ])



def _is_root_admin(message_or_user) -> bool:
    """Identify the primary DSS administrator regardless of the active bot context."""
    user = getattr(message_or_user, "from_user", message_or_user)
    return bool(user and getattr(user, "id", None) == ADMIN_ID)


def _is_global_admin(message_or_user) -> bool:
    return _current_mirror_id() is None and _is_admin(message_or_user)


def _mirror_order_keyboard(order: Order) -> InlineKeyboardMarkup:
    actions = []
    if order.status == "accepted":
        actions.append(InlineKeyboardButton(text="📦 Начать сборку", callback_data=f"order:approve:{order.id}"))
    elif order.status == "assembling":
        actions.append(InlineKeyboardButton(text="✅ Собрано", callback_data=f"order:assembled:{order.id}"))
    elif order.status == "assembled":
        if order.delivery_type == "cdek":
            actions.append(InlineKeyboardButton(text="🚚 Передано в доставку", callback_data=f"order:in_transit:{order.id}"))
        else:
            actions.append(InlineKeyboardButton(text="✅ Завершить заказ", callback_data=f"order:complete:{order.id}"))
    elif order.status == "in_transit":
        actions.append(InlineKeyboardButton(text="✅ Завершить заказ", callback_data=f"order:complete:{order.id}"))
    if order.status in ("accepted", "assembling", "assembled"):
        actions.append(InlineKeyboardButton(text="❌ Отклонить", callback_data=f"order:reject:{order.id}"))
    return InlineKeyboardMarkup(inline_keyboard=[actions]) if actions else InlineKeyboardMarkup(inline_keyboard=[])


async def _show_all_orders(message: Message) -> None:
    """Show active orders from the main DSS shop and every active mirror to the global admin."""
    active = ("accepted", "assembling", "assembled", "in_transit")
    async with SessionLocal() as session:
        rows = (await session.execute(
            select(Order, Mirror)
            .outerjoin(Mirror, Order.mirror_id == Mirror.id)
            .where(Order.status.in_(active))
            .order_by(Order.created_at.desc(), Order.id.desc())
            .limit(50)
        )).all()
        details = []
        for order, mirror in rows:
            items = (await session.execute(
                select(OrderItem).where(OrderItem.order_id == order.id).order_by(OrderItem.id)
            )).scalars().all()
            details.append((order, mirror, items))
    if not details:
        await answer_with_premium(
            message,
            "📦 Сейчас нет заказов, ожидающих обработки — ни в основном магазине, ни в зеркалах.",
            reply_markup=InlineKeyboardMarkup(inline_keyboard=[
                [InlineKeyboardButton(text="🔄 Обновить", callback_data="orders_all:refresh")],
                [InlineKeyboardButton(text="⬅️ Меню", callback_data="adm:menu")],
            ]),
        )
        return
    for order, mirror, items in details:
        source = "Основной DSS" if order.mirror_id is None else f"Зеркало @{mirror.username if mirror else 'неизвестно'}"
        item_lines = [
            f"• {item.brand_snapshot or 'Товар'} — {item.flavor_snapshot or ''} × {int(item.quantity or 1)}"
            for item in items
        ]
        delivery = "Самовывоз" if order.delivery_type == "pickup" else (
            f"СДЭК · {order.delivery_name or ''} · {order.delivery_phone or ''} · {order.delivery_address or ''}"
        )
        text = (
            f"📦 ЗАКАЗ DSS-{order.id:06d}\n"
            f"Магазин: {source}\n"
            f"Статус: {order.status}\n"
            f"Покупатель: ID {order.user_id}\n"
            f"Сумма: {float(order.total):.0f} ₽\n"
            f"Получение: {delivery}\n\n" + "\n".join(item_lines)
        )
        # Mirror owners may inspect their orders, but only the primary DSS admin
        # can change order statuses. Do not expose action buttons in owner views.
        await answer_with_premium(message, text)
    await answer_with_premium(
        message,
        f"Показано активных заказов: {len(details)}. Можно обновить список командой /orders.",
        reply_markup=InlineKeyboardMarkup(inline_keyboard=[
            [InlineKeyboardButton(text="🔄 Обновить список", callback_data="orders_all:refresh")],
            [InlineKeyboardButton(text="⬅️ Меню", callback_data="adm:menu")],
        ]),
    )


async def _show_mirror_orders(message: Message) -> None:
    mirror_id = _current_mirror_id()
    if mirror_id is None:
        return
    active = ("accepted", "assembling", "assembled", "in_transit")
    async with SessionLocal() as session:
        orders = (await session.execute(
            select(Order).where(Order.mirror_id == mirror_id, Order.status.in_(active))
            .order_by(Order.created_at.desc(), Order.id.desc()).limit(30)
        )).scalars().all()
        details = []
        for order in orders:
            rows = (await session.execute(
                select(OrderItem, Product).join(Product, Product.id == OrderItem.product_id)
                .where(OrderItem.order_id == order.id).order_by(OrderItem.id)
            )).all()
            details.append((order, rows))
    if not details:
        await answer_with_premium(message, "📦 В этом зеркале пока нет заказов, ожидающих обработки.")
        return
    for order, rows in details:
        item_lines = [f"• {(item.brand_snapshot or product.brand)} — {(item.flavor_snapshot or product.flavor)} × {int(item.quantity or 1)}" for item, product in rows]
        delivery = "Самовывоз" if order.delivery_type == "pickup" else f"СДЭК · {order.delivery_name or ''} · {order.delivery_phone or ''} · {order.delivery_address or ''}"
        text = (
            f"📦 ЗАКАЗ DSS-{order.id:06d}\n"
            f"Статус: {order.status}\n"
            f"Покупатель: ID {order.user_id}\n"
            f"Сумма: {float(order.total):.0f} ₽\n"
            f"Получение: {delivery}\n\n" + "\n".join(item_lines)
        )
        await answer_with_premium(message, text, reply_markup=_mirror_order_keyboard(order))


def _is_admin(message_or_user) -> bool:
    user = getattr(message_or_user, "from_user", message_or_user)
    return bool(_current_admin_id() and user and user.id == _current_admin_id())


def _admin_menu() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text="📦 Заказы всех магазинов", callback_data="adm:orders")],
        [InlineKeyboardButton(text="📦 Товары", callback_data="adm:products"), InlineKeyboardButton(text="➕ Добавить товар", callback_data="adm:add")],
        [InlineKeyboardButton(text="📊 Статистика", callback_data="adm:stats"), InlineKeyboardButton(text="🎟 Промокоды", callback_data="adm:promos")],
        [InlineKeyboardButton(text="📢 Рассылка", callback_data="adm:broadcast"), InlineKeyboardButton(text="Открыть Mini App", icon_custom_emoji_id="5193065010795911968", style="success", web_app=WebAppInfo(url=_current_miniapp_url()))],
    ])


async def send_message_safe(user_id: int, text: str) -> bool:
    if _current_bot() is None:
        return False
    try:
        await _current_bot().send_message(user_id, text, entities=_premium_entities(text), disable_web_page_preview=True)
        return True
    except TelegramForbiddenError:
        async with SessionLocal() as session:
            record = await session.get(User, user_id)
            if record:
                record.is_unreachable = True
                await session.commit()
        return False
    except Exception:
        log.exception("Не удалось отправить сообщение Telegram user_id=%s", user_id)
        return False


async def notify_admin(text: str, order_id: int | None = None) -> bool:
    if _current_bot() is None or not _current_admin_id():
        log.warning("Не могу уведомить админа: _current_admin_id() или бот не настроен")
        return False
    keyboard = None
    if order_id:
        keyboard = InlineKeyboardMarkup(inline_keyboard=[[
            InlineKeyboardButton(text="📦 Начать сборку", callback_data=f"order:approve:{order_id}"),
            InlineKeyboardButton(text="❌ Отклонить", callback_data=f"order:reject:{order_id}"),
        ], [InlineKeyboardButton(text="Открыть админку", icon_custom_emoji_id="5193065010795911968", style="success", web_app=WebAppInfo(url=_current_miniapp_url()))]])
    try:
        await _current_bot().send_message(_current_admin_id(), text, entities=_premium_entities(text), reply_markup=keyboard, disable_web_page_preview=True)
        return True
    except Exception:
        log.exception("Не удалось уведомить администратора")
        return False


async def publish_review(text: str, photo_path: str | None = None) -> bool:
    if _current_bot() is None or not REVIEWS_CHANNEL_ID:
        return False
    try:
        try:
            target: int | str = int(REVIEWS_CHANNEL_ID)
        except ValueError:
            target = REVIEWS_CHANNEL_ID
        if photo_path and Path(photo_path).is_file():
            await _current_bot().send_photo(target, FSInputFile(photo_path), caption=text[:1024], caption_entities=_premium_entities(text[:1024]))
            if len(text) > 1024:
                await _current_bot().send_message(target, text[1024:], entities=_premium_entities(text[1024:]), disable_web_page_preview=True)
        else:
            await _current_bot().send_message(target, text, entities=_premium_entities(text), disable_web_page_preview=True)
        return True
    except Exception:
        log.exception("Не удалось опубликовать отзыв в канал")
        return False


async def send_review_moderation(review_id: int, order_id: int, username: str | None, user_id: int, rating: int, review_text: str, photo_path: str | None = None) -> bool:
    if _current_bot() is None or not _current_admin_id():
        return False
    buyer = f"@{username}" if username and not username.isdigit() else f"ID {user_id}"
    text = (
        f"📝 НОВЫЙ ОТЗЫВ — ОЖИДАЕТ МОДЕРАЦИИ\n\n"
        f"Заказ: DSS-{order_id:06d}\nПокупатель: {buyer}\n"
        f"Оценка: {'★' * rating}{'☆' * (5-rating)}\n\n"
        f"{review_text}"
    )
    keyboard = InlineKeyboardMarkup(inline_keyboard=[[
        InlineKeyboardButton(text="✅ Опубликовать", callback_data=f"review:approve:{review_id}"),
        InlineKeyboardButton(text="❌ Отклонить", callback_data=f"review:reject:{review_id}"),
    ]])
    try:
        if photo_path and Path(photo_path).is_file():
            await _current_bot().send_photo(_current_admin_id(), FSInputFile(photo_path), caption=text[:1024], caption_entities=_premium_entities(text[:1024]), reply_markup=keyboard)
        else:
            await _current_bot().send_message(_current_admin_id(), text, entities=_premium_entities(text), reply_markup=keyboard, disable_web_page_preview=True)
        return True
    except Exception:
        log.exception("Не удалось отправить отзыв администратору на модерацию")
        return False


async def _stats_text() -> str:
    async with SessionLocal() as session:
        users = (await session.execute(select(func.count(User.id)))).scalar() or 0
        orders = (await session.execute(select(func.count(Order.id)).where(Order.status == "completed"))).scalar() or 0
        pending = (await session.execute(select(func.count(Order.id)).where(Order.status.in_(("accepted", "assembling", "assembled", "in_transit"))))).scalar() or 0
        revenue_rows = (await session.execute(
            select(Order.total, Order.delivery_type).where(Order.status == "completed")
        )).all()
        revenue = sum(
            max(0.0, float(total) - (DELIVERY_PRICE if delivery_type == "cdek" else 0.0))
            for total, delivery_type in revenue_rows
        )
        products = (await session.execute(select(func.count(Product.id)).where(Product.in_stock.is_(True), Product.stock_qty > 0))).scalar() or 0
        inventory_value = (await session.execute(select(func.coalesce(func.sum(Product.cost_price * Product.stock_qty), 0)).where(Product.cost_price.is_not(None)))).scalar() or 0
        inventory_untracked = (await session.execute(select(func.coalesce(func.sum(Product.stock_qty), 0)).where(Product.stock_qty > 0, Product.cost_price.is_(None)))).scalar() or 0
        sold_cost = (await session.execute(select(func.coalesce(func.sum(OrderItem.cost_price_snapshot * OrderItem.quantity), 0)).join(Order, Order.id == OrderItem.order_id).where(Order.status == "completed", OrderItem.cost_price_snapshot.is_not(None)))).scalar() or 0
        sold_untracked = (await session.execute(select(func.coalesce(func.sum(OrderItem.quantity), 0)).join(Order, Order.id == OrderItem.order_id).where(Order.status == "completed", OrderItem.cost_price_snapshot.is_(None)))).scalar() or 0
        top_rows = (await session.execute(
            select(OrderItem.product_id, func.sum(OrderItem.quantity).label("n"))
            .join(Order, Order.id == OrderItem.order_id)
            .where(Order.status == "completed")
            .group_by(OrderItem.product_id)
            .order_by(func.sum(OrderItem.quantity).desc())
            .limit(5)
        )).all()
        top = []
        for product_id, count in top_rows:
            p = await session.get(Product, product_id)
            if p:
                top.append(f"• {p.brand} — {p.flavor}: {count} шт.")
    return ("📊 СТАТИСТИКА DSS\n\n"
        f"👥 Пользователей: {users}\n📦 Подтверждено заказов: {orders}\n⏳ Ожидают решения: {pending}\n"
        f"💰 Выручка: {float(revenue):.0f} ₽\n🛒 Активных позиций каталога: {products}\n"
        f"📦 Себестоимость подтверждённых продаж: {float(sold_cost):.0f} ₽\n"
        f"🏪 Закупочная стоимость остатков: {float(inventory_value):.0f} ₽\n"
        f"⚠️ Продано без сохранённой закупки: {int(sold_untracked)} шт.\n"
        f"⚠️ Остаток без закупочной цены: {int(inventory_untracked)} шт.\n\n"
        "🏆 ТОП-ТОВАРЫ\n" + ("\n".join(top) if top else "Пока нет продаж."))


async def _show_products(message: Message):
    async with SessionLocal() as session:
        rows = (await session.execute(select(Product).order_by(Product.category_id, Product.number).limit(30))).scalars().all()
        categories = {c.id: c.name for c in (await session.execute(select(Category))).scalars().all()}
    if not rows:
        await answer_with_premium(message, "Товаров пока нет.", reply_markup=_admin_menu())
        return
    lines = ["📦 ТОВАРЫ (первые 30):"]
    buttons = []
    for p in rows:
        cost_text = f" · закупка {p.cost_price:.2f} ₽/шт." if p.cost_price is not None else " · закупка НЕ УКАЗАНА"
        lines.append(f"#{p.id} · {categories.get(p.category_id, 'Категория')} · {p.brand} — {p.flavor} · продажа {p.price:.0f} ₽{cost_text} · остаток {p.stock_qty} шт.")
        buttons.append([
            InlineKeyboardButton(text=f"✏️ Изменить #{p.id}", callback_data=f"adm:edit:{p.id}"),
            InlineKeyboardButton(text=f"🗑 Удалить #{p.id}", callback_data=f"adm:delete:{p.id}")
        ])
    buttons.append([InlineKeyboardButton(text="➕ Добавить товар", callback_data="adm:add")])
    buttons.append([InlineKeyboardButton(text="⬅️ Меню", callback_data="adm:menu")])
    await answer_with_premium(message, "\n".join(lines), reply_markup=InlineKeyboardMarkup(inline_keyboard=buttons))



async def _attach_product_photos(product_id: int, file_ids: list[str]) -> list[str]:
    if not _current_bot() or not file_ids:
        return []
    directory = Path("data/uploads/products")
    directory.mkdir(parents=True, exist_ok=True)
    urls = []
    async with SessionLocal() as session:
        product = await session.get(Product, product_id)
        if not product:
            return []
        current = product.images
        for file_id in file_ids[:max(0, 5 - len(current))]:
            try:
                info = await _current_bot().get_file(file_id)
                filename = f"{product_id}_{secrets.token_hex(12)}.webp"
                target = directory / filename
                temporary = target.with_suffix(".upload")
                if not info.file_path:
                    raise RuntimeError("Telegram не вернул путь к файлу фотографии")
                try:
                    await _current_bot().download_file(info.file_path, destination=temporary)
                    if not temporary.is_file() or temporary.stat().st_size == 0:
                        raise RuntimeError("Скачанный файл фотографии пуст")
                    optimized = await asyncio.to_thread(optimize_product_image, temporary.read_bytes())
                    target.write_bytes(optimized)
                finally:
                    temporary.unlink(missing_ok=True)
                urls.append(f"/uploads/products/{filename}")
                log.info("Фото товара %s сжато и сохранено: %s (%s байт)", product_id, filename, target.stat().st_size)
            except Exception:
                log.exception("Не удалось сохранить фото товара %s (file_id=%s)", product_id, file_id)
        product.image_urls = json.dumps(current + urls, ensure_ascii=False)
        await session.commit()
        log.info("Для товара %s записано фотографий: %s", product_id, len(product.images))
    return urls


async def _create_product_from_flow(message: Message, flow: dict):
    async with SessionLocal() as session:
        category = await session.get(Category, int(flow["category_id"]))
        if not category:
            await answer_with_premium(message, "Категория не найдена. Начни заново: /admin")
            return
        n = (await session.execute(select(func.max(Product.number)).where(Product.category_id == category.id))).scalar() or 0
        p = Product(category_id=category.id, number=n + 1, brand=flow["brand"], flavor=flow["flavor"],
                    price=float(flow["price"]), cost_price=flow.get("cost_price"), stock_qty=int(flow["stock_qty"]), in_stock=int(flow["stock_qty"]) > 0)
        session.add(p)
        await session.commit()
        await session.refresh(p)
    saved = await _attach_product_photos(p.id, flow.get("photo_file_ids", []))
    cost_text = f"{p.cost_price:.2f} ₽/шт." if p.cost_price is not None else "не указана"
    await answer_with_premium(message, f"✅ Товар добавлен: #{p.id}\n{p.brand} — {p.flavor}\nЦена продажи: {p.price:.0f} ₽\nЗакупка за 1 шт.: {cost_text}\nОстаток: {p.stock_qty} шт.\nФотографий: {len(saved)}", reply_markup=_admin_menu())


async def _broadcast(text: str):
    async with SessionLocal() as session:
        ids = list((await session.execute(select(User.id).where(User.is_unreachable.is_(False)))).scalars().all())
    sent = failed = 0
    for uid in ids:
        if await send_message_safe(uid, text):
            sent += 1
        else:
            failed += 1
        await asyncio.sleep(0.07)
    log.info("Broadcast finished sent=%s failed=%s total=%s", sent, failed, len(ids))
    if _current_bot() and _current_admin_id():
        await _current_bot().send_message(_current_admin_id(), f"✅ Рассылка завершена. Доставлено: {sent}, не доставлено: {failed}.")



def _ticket_ids(raw: str | None) -> list[int]:
    try:
        values = json.loads(raw or "[]")
        return [int(value) for value in values if int(value) > 0]
    except (TypeError, ValueError, json.JSONDecodeError):
        return []


def _append_ticket_ids(ticket, field: str, values: list[int]) -> None:
    current = _ticket_ids(getattr(ticket, field, "[]"))
    setattr(ticket, field, json.dumps(list(dict.fromkeys(current + [int(v) for v in values if v])), ensure_ascii=False))


async def notify_support_ticket(ticket_id: int, user_id: int, subject: str, initial_text: str) -> dict:
    if _current_bot() is None:
        return {}
    result = {}
    prompt = f"💬 Обращение DSS SUPPORT #{ticket_id} создано. Продолжи диалог прямо здесь — отправь следующим сообщением уточнение или вопрос. Администратор ответит в этом чате."
    try:
        sent_user = await _current_bot().send_message(user_id, prompt, entities=_premium_entities(prompt), disable_web_page_preview=True)
        result["user_bot_message_id"] = sent_user.message_id
    except Exception:
        log.exception("Не удалось отправить подтверждение DSS SUPPORT пользователю %s", user_id)
    if _current_admin_id():
        try:
            text = f"💬 НОВОЕ ОБРАЩЕНИЕ DSS SUPPORT #{ticket_id}\nПользователь: {user_id}\nТема: {subject}\n\n{initial_text[:3700]}"
            keyboard = InlineKeyboardMarkup(inline_keyboard=[[
                InlineKeyboardButton(text="Ответить", icon_custom_emoji_id="5443038326535759644", callback_data=f"support:reply:{ticket_id}"),
                InlineKeyboardButton(text="Закрыть тикет", callback_data=f"support:close:{ticket_id}"),
            ]])
            sent_admin = await _current_bot().send_message(_current_admin_id(), text, entities=_premium_entities(text), reply_markup=keyboard, disable_web_page_preview=True)
            result["admin_bot_message_id"] = sent_admin.message_id
        except Exception:
            log.exception("Не удалось уведомить администратора о DSS SUPPORT #%s", ticket_id)
    return result


async def close_support_ticket(ticket_id: int) -> dict:
    if _current_bot() is None:
        return {"closed": False, "deleted": 0, "failed": 0}
    async with SessionLocal() as session:
        ticket = await session.get(SupportTicket, ticket_id)
        if not ticket:
            return {"closed": False, "deleted": 0, "failed": 0}
        if ticket.status == "closed":
            return {"closed": True, "deleted": 0, "failed": 0}
        ticket.status = "closed"
        await session.commit()
        user_id = ticket.user_id
        user_ids = _ticket_ids(ticket.user_message_ids) + _ticket_ids(ticket.user_bot_message_ids)
        admin_ids = _ticket_ids(ticket.admin_message_ids) + _ticket_ids(ticket.admin_bot_message_ids)
    deleted = failed = 0
    for chat_id, message_ids in ((user_id, user_ids), (_current_admin_id(), admin_ids)):
        if not chat_id:
            continue
        for message_id in dict.fromkeys(message_ids):
            try:
                await _current_bot().delete_message(chat_id, message_id)
                deleted += 1
            except Exception:
                failed += 1
                log.info("Не удалось удалить сообщение DSS SUPPORT: chat=%s message=%s", chat_id, message_id)
    return {"closed": True, "deleted": deleted, "failed": failed}



async def _handle_support_user_message(message: Message):
    if _current_bot() is None or not _current_admin_id() or not message.from_user:
        return
    text = (message.text or message.caption or "").strip()
    if not text or text.startswith("/"):
        return
    async with SessionLocal() as session:
        ticket = (await session.execute(
            select(SupportTicket).where(SupportTicket.user_id == message.from_user.id, SupportTicket.status == "open")
            .order_by(SupportTicket.id.desc()).limit(1)
        )).scalar_one_or_none()
        if not ticket:
            return
        ticket_id = ticket.id
        _append_ticket_ids(ticket, "user_message_ids", [message.message_id])
        session.add(SupportMessage(ticket_id=ticket_id, sender_id=message.from_user.id, is_admin=False, text=text))
        await session.commit()
    keyboard = InlineKeyboardMarkup(inline_keyboard=[[
        InlineKeyboardButton(text="Ответить", icon_custom_emoji_id="5443038326535759644", callback_data=f"support:reply:{ticket_id}"),
        InlineKeyboardButton(text="Закрыть тикет", callback_data=f"support:close:{ticket_id}"),
    ]])
    forwarded_text = f"💬 DSS SUPPORT #{ticket_id} · сообщение пользователя {message.from_user.id}\n\n{text[:3800]}"
    forwarded = await _current_bot().send_message(_current_admin_id(), forwarded_text, entities=_premium_entities(forwarded_text), reply_markup=keyboard, disable_web_page_preview=True)
    async with SessionLocal() as session:
        ticket = await session.get(SupportTicket, ticket_id)
        if ticket and ticket.status == "open":
            _append_ticket_ids(ticket, "admin_bot_message_ids", [forwarded.message_id])
            await session.commit()


def _register_handlers(dp: Dispatcher) -> None:
    @dp.message(CommandStart())
    async def start(message: Message) -> None:
        if not message.from_user:
            return
        user_id = message.from_user.id
        username = message.from_user.username or message.from_user.full_name
        parts = (message.text or "").split(maxsplit=1)
        referrer_id = None
        if len(parts) > 1 and parts[1].startswith("ref_"):
            try:
                candidate = int(parts[1][4:])
                if candidate != user_id:
                    referrer_id = candidate
            except ValueError:
                pass
        new_ref = False
        async with SessionLocal() as session:
            record = await session.get(User, user_id)
            if record is None:
                referrer = await session.get(User, referrer_id) if referrer_id else None
                record = User(id=user_id, username=username, referrer_id=referrer.id if referrer else None)
                session.add(record)
                new_ref = bool(referrer)
            else:
                record.username = username
                record.is_unreachable = False
                if record.referrer_id is None and referrer_id and not record.first_purchase_done:
                    referrer = await session.get(User, referrer_id)
                    if referrer:
                        record.referrer_id = referrer.id
                        new_ref = True
            await session.commit()
        if new_ref and referrer_id:
            await send_message_safe(referrer_id, "🔔 По вашей ссылке пришёл новый пользователь. Бонус появится после его первой подтверждённой покупки.")
        await answer_with_premium(message, "💨 DEAD SMOKE STORE\n\nКаталог, корзина, промокоды и заказы — в магазине ниже.", reply_markup=_shop_keyboard())
    @dp.message(Command("myid"))
    async def myid(message: Message):
        if message.from_user:
            await answer_with_premium(message, f"Твой Telegram ID: `{message.from_user.id}`", parse_mode="Markdown")

    @dp.message(Command("admin"))
    async def admin(message: Message):
        if not _is_admin(message):
            await answer_with_premium(message, "Эта команда доступна только администратору.")
            return
        _current_admin_flow().pop(message.from_user.id, None)
        if _current_mirror_id() is not None:
            await _show_mirror_orders(message)
            return
        await answer_with_premium(message, "👑 DEAD SMOKE STORE — управление магазином\n\nВыбери нужный раздел:", reply_markup=_admin_menu())

    @dp.message(Command("orders"))
    async def all_orders_command(message: Message):
        if not _is_global_admin(message):
            await answer_with_premium(message, "Команда /orders доступна главному администратору в основном DSS-боте.")
            return
        await _show_all_orders(message)

    @dp.message(Command("orders_all"))
    async def emergency_all_orders_command(message: Message):
        if not _is_root_admin(message):
            await answer_with_premium(message, "Команда доступна только главному администратору DSS.")
            return
        await _show_all_orders(message)

    @dp.message(Command("stats"))
    async def stats(message: Message):
        if not _is_admin(message):
            await answer_with_premium(message, "Команда доступна только администратору.")
            return
        if _current_mirror_id() is not None:
            async with SessionLocal() as session:
                mid = _current_mirror_id()
                total = int((await session.execute(select(func.count(Order.id)).where(Order.mirror_id == mid))).scalar() or 0)
                completed = int((await session.execute(select(func.count(Order.id)).where(Order.mirror_id == mid, Order.status == "completed"))).scalar() or 0)
                revenue = float((await session.execute(select(func.coalesce(func.sum(Order.total), 0)).where(Order.mirror_id == mid, Order.status == "completed"))).scalar() or 0)
                customers = int((await session.execute(select(func.count(func.distinct(Order.user_id))).where(Order.mirror_id == mid))).scalar() or 0)
            await answer_with_premium(message, f"📊 СТАТИСТИКА ЗЕРКАЛА\nВсего заказов: {total}\nЗавершено: {completed}\nПокупателей: {customers}\nОборот завершённых заказов: {revenue:.0f} ₽")
            return
        await answer_with_premium(message, await _stats_text(), reply_markup=_admin_menu())

    @dp.message(Command("broadcast"))
    async def broadcast_start(message: Message):
        if not _is_global_admin(message):
            await answer_with_premium(message, "Команда доступна только администратору.")
            return
        _current_admin_flow()[message.from_user.id] = {"step": "broadcast"}
        await answer_with_premium(message, "📢 Отправь следующим сообщением текст рассылки.\n/cancel — отмена.")

    @dp.message(Command("newpromo"))
    async def newpromo(message: Message):
        if not _is_global_admin(message):
            await answer_with_premium(message, "Команда доступна только администратору.")
            return
        args = (message.text or "").split()
        if len(args) < 4:
            await answer_with_premium(message, "Формат:\n/newpromo КОД fixed|percent СУММА owner_id max_uses\n\nПример: /newpromo DSS10 percent 10 0 100\nКод можно заменить на AUTO для генерации.")
            return
        _, code, kind, amount_s, *tail = args
        try:
            amount = float(amount_s.replace(",", "."))
            owner_id = int(tail[0]) if tail else 0
            max_uses = int(tail[1]) if len(tail) > 1 else 1
            if (not math.isfinite(amount) or kind not in ("fixed", "percent")
                    or amount <= 0 or amount > 10000000
                    or (kind == "percent" and amount > 100) or owner_id < 0
                    or max_uses < 1 or max_uses > 1000000):
                raise ValueError()
            async with SessionLocal() as session:
                if code.upper() == "AUTO":
                    from api import _create_promo
                    result_code = await _create_promo(session, owner_id, kind, amount, max_uses, "admin")
                else:
                    result_code = code.upper()
                    if not re.fullmatch(r"[A-Z0-9_-]{1,16}", result_code) or await session.get(Promocode, result_code):
                        await answer_with_premium(message, "Код должен содержать латиницу, цифры, дефис или подчёркивание (до 16 символов) и быть уникальным.")
                        return
                    session.add(Promocode(code=result_code, owner_id=owner_id, kind=kind, amount=amount, used=False, created_by="admin", max_uses=max_uses, used_count=0))
                await session.commit()
            await answer_with_premium(message, f"✅ Промокод создан: {result_code}\nСкидка: {'−'+str(amount)+'%' if kind == 'percent' else f'−{amount:.0f} ₽'}\nВладелец: {owner_id} · активаций: {max_uses}")
        except (ValueError, TypeError):
            await answer_with_premium(message, "Неверные параметры. Пример: /newpromo DSS10 percent 10 0 100")

    @dp.message(Command("allpromos"))
    async def allpromos(message: Message):
        if not _is_global_admin(message):
            await answer_with_premium(message, "Команда доступна только администратору.")
            return
        async with SessionLocal() as session:
            rows = (await session.execute(select(Promocode).where(Promocode.used.is_(False), Promocode.used_count < Promocode.max_uses).order_by(Promocode.code).limit(100))).scalars().all()
        if not rows:
            await answer_with_premium(message, "Активных промокодов нет.")
            return
        lines = ["🎟 АКТИВНЫЕ ПРОМОКОДЫ:"]
        for p in rows:
            discount = f"−{p.amount:g}%" if p.kind == "percent" else f"−{p.amount:.0f} ₽"
            lines.append(f"• {p.code} — {discount}; владелец {p.owner_id}; {p.used_count}/{p.max_uses}")
        await answer_with_premium(message, "\n".join(lines))

    @dp.message(Command("user"))
    async def user_command(message: Message):
        if not _is_global_admin(message):
            await answer_with_premium(message, "Команда доступна только администратору.")
            return
        args = (message.text or "").split()
        if len(args) < 2:
            await answer_with_premium(message, "Формат:\n/user ID — статистика\n/user ban ID\n/user unban ID\n/user reset ID")
            return
        try:
            if args[1] in ("ban", "unban", "reset"):
                action, uid = args[1], int(args[2])
            else:
                action, uid = "info", int(args[1])
        except (ValueError, IndexError):
            await answer_with_premium(message, "Укажи корректный Telegram ID.")
            return
        if uid == _current_admin_id() and action in ("ban", "reset"):
            await answer_with_premium(message, "Нельзя заблокировать или сбросить самого администратора.")
            return
        async with SessionLocal() as session:
            u = await session.get(User, uid)
            if not u:
                await answer_with_premium(message, "Пользователь не найден в базе.")
                return
            if action == "ban":
                u.is_banned = True
            elif action == "unban":
                u.is_banned = False
            elif action == "reset":
                pending_order = (await session.execute(
                    select(Order.id).where(
                        Order.user_id == uid,
                        Order.status.in_(("accepted", "assembling", "assembled", "in_transit")),
                    ).limit(1)
                )).first()
                if pending_order:
                    await answer_with_premium(message, "⚠️ Нельзя сбросить статистику, пока у пользователя есть незавершённый заказ.")
                    return
                u.balance = 0
                u.referrals_count = 0
                u.next_bonus_at = 10
                completed_orders = int((await session.execute(
                    select(func.count(Order.id)).where(Order.user_id == uid, Order.status == "completed")
                )).scalar() or 0)
                # Preserve the first-purchase flag when history is retained, or a later order
                # could issue another referral coupon for the same buyer.
                u.first_purchase_done = completed_orders > 0
                owned_codes = select(Promocode.code).where(Promocode.owner_id == uid)
                await session.execute(delete(CartPromo).where(CartPromo.code.in_(owned_codes)))
                await session.execute(delete(CartPromo).where(CartPromo.user_id == uid))
                await session.execute(delete(Promocode).where(Promocode.owner_id == uid))
            await session.commit()
            count = (await session.execute(select(func.count(Order.id)).where(Order.user_id == uid, Order.status == "completed"))).scalar() or 0
            text = f"👤 Пользователь: {u.username or 'без username'}\nID: {uid}\nПотрачено: {u.balance:.0f} ₽\nПокупок: {count}\nРефералов: {u.referrals_count}\nСтатус: {'🔴 Заблокирован' if u.is_banned else '🟢 Активен'}"
        if action == "ban":
            await send_message_safe(uid, "❌ Доступ к магазину заблокирован администратором.")
        elif action == "unban":
            await send_message_safe(uid, "✅ Доступ к магазину восстановлен.")
        await answer_with_premium(message, {"ban": "🔴 Пользователь заблокирован.", "unban": "🟢 Пользователь разблокирован.", "reset": "♻️ Статистика пользователя сброшена. История заказов сохранена.", "info": text}[action])

    @dp.message(Command("wipeusers"))
    async def wipeusers(message: Message):
        if not _is_global_admin(message):
            await answer_with_premium(message, "Команда доступна только администратору.")
            return
        kb = InlineKeyboardMarkup(inline_keyboard=[[
            InlineKeyboardButton(text="⚠️ Да, сбросить статистику", callback_data="adm:wipe:yes"),
            InlineKeyboardButton(text="Отмена", callback_data="adm:menu")
        ]])
        await answer_with_premium(message, "⚠️ Сбросить статистику ВСЕХ пользователей, кроме администратора?\n\nБудут обнулены траты, рефералы и промокоды. История заказов и аккаунты сохранятся.", reply_markup=kb)

    @dp.message(Command("cancel"))
    async def cancel(message: Message):
        if not _is_admin(message):
            return
        _current_admin_flow().pop(message.from_user.id, None)
        await answer_with_premium(message, "Текущее действие отменено.", reply_markup=_admin_menu())


    @dp.message(Command("support"))
    async def support_command(message: Message):
        if not _is_global_admin(message):
            await answer_with_premium(message, "Команда доступна только администратору.")
            return
        async with SessionLocal() as session:
            tickets = (await session.execute(
                select(SupportTicket).where(SupportTicket.status == "open")
                .order_by(SupportTicket.updated_at.desc(), SupportTicket.id.desc()).limit(50)
            )).scalars().all()
            data = []
            for ticket in tickets:
                first = (await session.execute(
                    select(SupportMessage).where(SupportMessage.ticket_id == ticket.id)
                    .order_by(SupportMessage.id).limit(1)
                )).scalar_one_or_none()
                data.append((ticket.id, ticket.user_id, ticket.subject, first.text if first else ""))
        if not data:
            await answer_with_premium(message, "Открытых обращений DSS SUPPORT нет.")
            return
        for ticket_id, user_id, subject, initial_text in data:
            text = f"💬 DSS SUPPORT #{ticket_id}\nПользователь: {user_id}\nТема: {subject}\n\n{initial_text[:3500]}"
            keyboard = InlineKeyboardMarkup(inline_keyboard=[[
                InlineKeyboardButton(text="Ответить", icon_custom_emoji_id="5443038326535759644", callback_data=f"support:reply:{ticket_id}"),
                InlineKeyboardButton(text="Закрыть тикет", callback_data=f"support:close:{ticket_id}"),
            ]])
            sent = await message.answer(text, entities=_premium_entities(text), reply_markup=keyboard, disable_web_page_preview=True)
            async with SessionLocal() as session:
                ticket = await session.get(SupportTicket, ticket_id)
                if ticket and ticket.status == "open":
                    _append_ticket_ids(ticket, "admin_bot_message_ids", [sent.message_id])
                    await session.commit()

    @dp.message(Command("help"))
    async def help_command(message: Message):
        await answer_with_premium(message, "Команды:\n/start — открыть магазин\n/support — открытые обращения DSS SUPPORT (админ)\n/admin — меню управления\n/stats — статистика\n/broadcast — рассылка\n/newpromo — создать промокод\n/allpromos — активные промокоды\n/user — управление пользователем\n/wipeusers — сброс статистики пользователей\n/cancel — отмена действия")


    @dp.callback_query(F.data.startswith("support:"))
    async def support_callbacks(callback: CallbackQuery):
        if not _is_global_admin(callback):
            await callback.answer("Нет доступа", show_alert=True)
            return
        _, action, ticket_raw = callback.data.split(":")
        ticket_id = int(ticket_raw)
        if action == "reply":
            async with SessionLocal() as session:
                ticket = await session.get(SupportTicket, ticket_id)
                if not ticket or ticket.status == "closed":
                    await callback.answer("Тикет уже закрыт", show_alert=True)
                    return
            _current_admin_flow()[callback.from_user.id] = {"step": "support_reply", "ticket_id": ticket_id}
            await callback.answer(f"Отправь ответ по тикету #{ticket_id} следующим сообщением.")
        elif action == "close":
            result = await close_support_ticket(ticket_id)
            if _current_admin_flow().get(callback.from_user.id, {}).get("ticket_id") == ticket_id:
                _current_admin_flow().pop(callback.from_user.id, None)
            await callback.answer(f"Тикет закрыт. Удалено: {result['deleted']}; не удалось удалить: {result['failed']}.", show_alert=True)

    @dp.callback_query(F.data.startswith("adm:"))
    async def admin_callbacks(callback: CallbackQuery):
        if not _is_global_admin(callback):
            await callback.answer("Нет доступа", show_alert=True)
            return
        data = callback.data.split(":")
        action = data[1]
        if action == "menu":
            await callback.message.edit_text("👑 Управление Dead Smoke Store", reply_markup=_admin_menu())
        elif action == "orders":
            await _show_all_orders(callback.message)
        elif action == "products":
            await _show_products(callback.message)
        elif action == "stats":
            await answer_with_premium(callback.message, await _stats_text())
        elif action == "promos":
            await answer_with_premium(callback.message, "🎟 Команды промокодов:\n/newpromo КОД fixed|percent СУММА owner_id max_uses\n/allpromos — список активных")
        elif action == "broadcast":
            _current_admin_flow()[callback.from_user.id] = {"step": "broadcast"}
            await answer_with_premium(callback.message, "📢 Отправь следующим сообщением текст рассылки.\n/cancel — отмена.")
        elif action == "add":
            async with SessionLocal() as session:
                cats = (await session.execute(select(Category).order_by(Category.id))).scalars().all()
            kb = InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(text=c.name, callback_data=f"adm:cat:{c.id}")] for c in cats])
            await answer_with_premium(callback.message, "Выбери категорию нового товара:", reply_markup=kb)
        elif action == "cat":
            _current_admin_flow()[callback.from_user.id] = {"step": "brand", "category_id": int(data[2])}
            await answer_with_premium(callback.message, "Введи бренд товара:")
        elif action == "edit":
            pid = int(data[2])
            _current_admin_flow()[callback.from_user.id] = {"step": "edit_product", "product_id": pid}
            await answer_with_premium(callback.message, f"Введи данные товара #{pid} одной строкой:\nБренд | вариант/вкус | цена продажи | количество | закупка за 1 шт.\n\nПример: Brand | Mint | 500 | 12 | 250\nЧтобы не менять закупочную цену, используй старый формат из 4 полей.")
        elif action == "delete":
            pid = int(data[2])
            blocked = False
            async with SessionLocal() as session:
                p = await session.get(Product, pid)
                if p:
                    pending = (await session.execute(
                        select(OrderItem.id)
                        .join(Order, Order.id == OrderItem.order_id)
                        .where(
                            OrderItem.product_id == pid,
                            Order.status.in_(("accepted", "assembling", "assembled", "in_transit")),
                        )
                        .limit(1)
                    )).first()
                    if pending:
                        blocked = True
                    else:
                        used = (await session.execute(select(OrderItem.id).where(OrderItem.product_id == pid).limit(1))).first()
                        if used:
                            p.stock_qty = 0
                            p.in_stock = False
                        else:
                            await session.execute(delete(CartItem).where(CartItem.product_id == pid))
                            await session.delete(p)
                        await session.commit()
            if blocked:
                await answer_with_premium(callback.message, f"⚠️ Нельзя скрыть товар #{pid}, пока по нему есть незавершённый заказ.")
            else:
                await answer_with_premium(callback.message, f"🗑 Товар #{pid} удалён или скрыт из каталога.")
        elif action == "wipe" and data[2] == "yes":
            async with SessionLocal() as session:
                pending_order = (await session.execute(
                    select(Order.id).where(
                        Order.status.in_(("accepted", "assembling", "assembled", "in_transit"))
                    ).limit(1)
                )).first()
                if pending_order:
                    await answer_with_premium(callback.message, "⚠️ Сначала заверши или отклони все незавершённые заказы, затем повтори сброс статистики.")
                    await callback.answer()
                    return
                users = (await session.execute(select(User).where(User.id != _current_admin_id()))).scalars().all()
                completed_buyer_ids = set((await session.execute(
                    select(Order.user_id).where(Order.status == "completed").distinct()
                )).scalars().all())
                for u in users:
                    u.balance = 0
                    u.referrals_count = 0
                    u.next_bonus_at = 10
                    # Keep the historical first-purchase guard because order history remains.
                    u.first_purchase_done = u.id in completed_buyer_ids
                await session.execute(delete(CartPromo))
                await session.execute(delete(Promocode).where(Promocode.owner_id != _current_admin_id()))
                await session.commit()
            await answer_with_premium(callback.message, "♻️ Статистика всех пользователей сброшена. Аккаунты и история заказов сохранены.")
        await callback.answer()

    @dp.callback_query(F.data.startswith("review:"))
    async def review_callbacks(callback: CallbackQuery):
        if not _is_global_admin(callback):
            await callback.answer("Нет доступа", show_alert=True)
            return
        try:
            _, decision, review_id_s = callback.data.split(":")
            review_id = int(review_id_s)
            if decision not in ("approve", "reject"):
                raise ValueError("Неизвестное действие.")
            async with SessionLocal() as session:
                review = await session.get(Review, review_id)
                if not review:
                    await callback.answer("Отзыв не найден.", show_alert=True)
                    return
                if decision == "reject":
                    changed = await session.execute(
                        update(Review)
                        .where(Review.id == review_id, Review.status == "pending")
                        .values(status="rejected")
                    )
                    if changed.rowcount != 1:
                        await callback.answer("Этот отзыв уже обработан.", show_alert=True)
                        return
                    await session.commit()
                    await callback.message.edit_reply_markup(reply_markup=None)
                    await answer_with_premium(callback.message, f"❌ Отзыв №{review_id} отклонён.")
                    await callback.answer("Отзыв отклонён")
                    return
                claimed = await session.execute(
                    update(Review)
                    .where(Review.id == review_id, Review.status == "pending")
                    .values(status="publishing")
                )
                if claimed.rowcount != 1:
                    await callback.answer("Этот отзыв уже обрабатывается или опубликован.", show_alert=True)
                    return
                buyer = await session.get(User, review.user_id)
                review_user_id = review.user_id
                username = buyer.username if buyer else None
                order_id, rating, review_text = review.order_id, review.rating, review.text or ""
                photo_path = str(Path("data/uploads/reviews") / Path(review.photo_id).name) if review.has_photo and review.photo_id else None
                await session.commit()
            published = await publish_review(
                f"💨 DEAD SMOKE STORE | ОТЗЫВЫ ПОКУПАТЕЛЕЙ\n\n"
                f"⭐ Оценка: {'★' * rating}{'☆' * (5-rating)}\n"
                f"🛍 Покупка подтверждена · заказ №{order_id}\n"
                f"👤 Покупатель: {('@' + username) if username and not username.isdigit() else 'Покупатель DSS'}\n\n"
                f"«{review_text}»\n\n"
                f"DEAD SMOKE STORE",
                photo_path=photo_path,
            )
            async with SessionLocal() as session:
                if published:
                    await session.execute(
                        update(Review)
                        .where(Review.id == review_id, Review.status == "publishing")
                        .values(status="published", published_at=datetime.utcnow())
                    )
                    await session.commit()
                else:
                    await session.execute(
                        update(Review)
                        .where(Review.id == review_id, Review.status == "publishing")
                        .values(status="pending")
                    )
                    await session.commit()
            if not published:
                await callback.answer("Не удалось опубликовать. Проверь права бота и ID канала.", show_alert=True)
                return
            try:
                from api import _sync_club_activity
                async with SessionLocal() as session:
                    reward_messages = await _sync_club_activity(session, review_user_id)
                    await session.commit()
                for reward_message in reward_messages:
                    await send_message_safe(review_user_id, reward_message)
            except Exception:
                log.exception("Не удалось синхронизировать DSS CLUB после публикации отзыва")
            await callback.message.edit_reply_markup(reply_markup=None)
            await answer_with_premium(callback.message, f"✅ Отзыв №{review_id} опубликован в @OTZOV_DSS.")
            await callback.answer("Опубликовано")
        except Exception:
            log.exception("Review moderation callback failed")
            await callback.answer("Не удалось обработать отзыв.", show_alert=True)

    @dp.callback_query(F.data.startswith("orders_all:"))
    async def emergency_orders_refresh(callback: CallbackQuery):
        if not _is_root_admin(callback):
            await callback.answer("Нет доступа", show_alert=True)
            return
        await _show_all_orders(callback.message)
        await callback.answer("Список обновлён")

    @dp.callback_query(F.data.startswith("order:"))
    async def order_callbacks(callback: CallbackQuery):
        mirror_context = _current_mirror_id()
        root_admin = _is_root_admin(callback)
        if mirror_context is None:
            if not _is_global_admin(callback):
                await callback.answer("Нет доступа", show_alert=True)
                return
        elif not root_admin:
            # A mirror owner is not allowed to process orders, even in their own bot.
            # Only the primary DSS administrator can use order action callbacks.
            await callback.answer("Обрабатывать заказы может только главный администратор DSS.", show_alert=True)
            return
        try:
            _, decision, order_id_s = callback.data.split(":")
            order_id = int(order_id_s)
            if decision not in {"approve", "reject", "assembled", "in_transit", "complete"}:
                raise ValueError("Неизвестное действие с заказом.")
            if mirror_context is None or root_admin:
                from api import _set_order_status
                target_status = {
                    "approve": "assembling",
                    "reject": "rejected",
                    "assembled": "assembled",
                    "in_transit": "in_transit",
                    "complete": "completed",
                }[decision]
                result = await _set_order_status(
                    order_id, target_status, actor_id=ADMIN_ID,
                    enforce_mirror_scope=False,
                )
            else:
                from api import _process_order
                result = await _process_order(
                    order_id, decision,
                    mirror_id=mirror_context, owner_id=_current_admin_id(),
                )
            await callback.message.edit_reply_markup(reply_markup=None)
            action_labels = {
                "approve": "Начата сборка",
                "reject": "Заказ отклонён",
                "assembled": "Заказ собран",
                "in_transit": "Заказ передан в доставку",
                "complete": "Заказ завершён",
            }
            await callback.answer(action_labels[decision])
            await answer_with_premium(callback.message, f"✅ Заказ №{order_id}: {action_labels[decision]}.")
        except Exception as exc:
            log.exception("Order callback failed")
            await callback.answer(str(getattr(exc, "detail", "Не удалось обработать заказ.")), show_alert=True)

    @dp.message()
    async def admin_flow_message(message: Message):
        if not message.from_user:
            return
        if not _is_admin(message):
            if _current_mirror_id() is not None:
                await answer_with_premium(message, "Для поддержки открой вкладку DSS SUPPORT в Mini App. Диалог продолжится в основном DSS-боте.")
                return
            await _handle_support_user_message(message)
            return
        flow = _current_admin_flow().get(message.from_user.id)
        if not flow:
            return
        text = (message.text or "").strip()
        step = flow.get("step")
        if step == "support_reply":
            ticket_id = int(flow["ticket_id"])
            if not text:
                await answer_with_premium(message, "Отправь текстовый ответ или закрой тикет кнопкой.")
                return
            async with SessionLocal() as session:
                ticket = await session.get(SupportTicket, ticket_id)
                if not ticket or ticket.status == "closed":
                    _current_admin_flow().pop(message.from_user.id, None)
                    await answer_with_premium(message, "Тикет уже закрыт.")
                    return
                user_id = ticket.user_id
                _append_ticket_ids(ticket, "admin_message_ids", [message.message_id])
                await session.commit()
            reply_text = f"💬 DSS SUPPORT · #{ticket_id}\n\n{text}"
            try:
                sent = await _current_bot().send_message(user_id, reply_text[:4096], entities=_premium_entities(reply_text[:4096]), disable_web_page_preview=True)
            except Exception:
                log.exception("Не удалось отправить ответ по DSS SUPPORT #%s пользователю %s", ticket_id, user_id)
                await answer_with_premium(message, "Не удалось доставить ответ пользователю. Проверь, не заблокировал ли он бота.")
                return
            async with SessionLocal() as session:
                ticket = await session.get(SupportTicket, ticket_id)
                if ticket:
                    _append_ticket_ids(ticket, "user_bot_message_ids", [sent.message_id])
                    session.add(SupportMessage(ticket_id=ticket_id, sender_id=message.from_user.id, is_admin=True, text=text))
                    await session.commit()
            return
        if step == "broadcast":
            if not text:
                await answer_with_premium(message, "Нужен текст. Попробуй ещё раз или /cancel.")
                return
            _current_admin_flow().pop(message.from_user.id, None)
            await answer_with_premium(message, "⏳ Рассылка запущена. По завершении пришлю отчёт.")
            asyncio.create_task(_broadcast(text))
        elif step == "brand":
            flow["brand"] = text
            flow["step"] = "flavor"
            await answer_with_premium(message, "Введи вкус или вариант товара:")
        elif step == "flavor":
            flow["flavor"] = text
            flow["step"] = "price"
            await answer_with_premium(message, "Введи цену в рублях (число):")
        elif step == "price":
            try:
                price = float(text.replace(",", "."))
                if price <= 0: raise ValueError()
            except ValueError:
                await answer_with_premium(message, "Цена должна быть числом больше нуля. Повтори или /cancel.")
                return
            flow["price"] = price
            flow["step"] = "cost_price"
            await answer_with_premium(message, "Укажи закупочную цену за 1 штуку в рублях. Если пока неизвестна — напиши «пропустить». Можно указать 0:")
        elif step == "cost_price":
            if text.lower() in ("пропустить", "пропуск", "нет", "—", "-"):
                flow["cost_price"] = None
            else:
                try:
                    cost = float(text.replace(",", "."))
                    if cost < 0 or cost > 10000000: raise ValueError()
                    flow["cost_price"] = cost
                except ValueError:
                    await answer_with_premium(message, "Закупочная цена должна быть числом от 0 до 10 000 000 ₽ или напиши «пропустить».")
                    return
            flow["step"] = "stock_qty"
            await answer_with_premium(message, "Сколько штук есть на складе? Введи целое число, можно 0:")
        elif step == "stock_qty":
            try:
                qty = int(text)
                if qty < 0 or qty > 1000000: raise ValueError()
            except ValueError:
                await answer_with_premium(message, "Количество должно быть целым числом от 0 до 1 000 000.")
                return
            flow["stock_qty"] = qty
            flow["step"] = "photos"
            flow["photo_file_ids"] = []
            await answer_with_premium(message, "Отправь до 5 фотографий товара (можно альбомом). Когда закончишь — напиши «Готово». Если фото не нужны, сразу напиши «Готово».")
        elif step == "photos":
            if message.photo:
                if len(flow.get("photo_file_ids", [])) >= 5:
                    await answer_with_premium(message, "Уже набрано 5 фотографий. Напиши «Готово».")
                    return
                flow.setdefault("photo_file_ids", []).append(message.photo[-1].file_id)
                await answer_with_premium(message, f"Фото принято: {len(flow['photo_file_ids'])}/5. Отправь ещё или напиши «Готово».")
                return
            if text.lower() in ("готово", "готов", "done", "/done"):
                _current_admin_flow().pop(message.from_user.id, None)
                if flow.get("product_id"):
                    saved = await _attach_product_photos(flow["product_id"], flow.get("photo_file_ids", []))
                    await answer_with_premium(message, f"✅ Фотографии добавлены: {len(saved)}.", reply_markup=_admin_menu())
                else:
                    await _create_product_from_flow(message, flow)
                return
            await answer_with_premium(message, "Отправь фотографию или напиши «Готово».")
            return
        elif step == "edit_product":
            parts = [x.strip() for x in text.split("|")]
            if len(parts) not in (4, 5):
                await answer_with_premium(message, "Формат: Бренд | вкус | цена продажи | количество | закупка/шт. Например: Brand | Mint | 500 | 12 | 250")
                return
            try:
                price, qty = float(parts[2].replace(",", ".")), int(parts[3])
                cost = float(parts[4].replace(",", ".")) if len(parts) == 5 and parts[4] else None
                if price <= 0 or qty < 0 or (cost is not None and (cost < 0 or cost > 10000000)): raise ValueError()
            except ValueError:
                await answer_with_premium(message, "Цена продажи должна быть больше 0, количество — целым числом от 0, закупка — числом от 0.")
                return
            async with SessionLocal() as session:
                p = await session.get(Product, flow["product_id"])
                if not p:
                    await answer_with_premium(message, "Товар не найден.")
                else:
                    pending = None
                    if qty == 0:
                        pending = (await session.execute(
                            select(OrderItem.id)
                            .join(Order, Order.id == OrderItem.order_id)
                            .where(
                                OrderItem.product_id == p.id,
                                Order.status.in_(("accepted", "assembling", "assembled", "in_transit")),
                            )
                            .limit(1)
                        )).first()
                    if pending:
                        await answer_with_premium(message, "⚠️ Нельзя обнулить остаток, пока по товару есть незавершённый заказ.")
                    else:
                        p.brand, p.flavor, p.price = parts[0], parts[1], price
                        p.stock_qty, p.in_stock = qty, qty > 0
                        if len(parts) == 5:
                            p.cost_price = cost
                        await session.commit()
                        flow["step"] = "photos"
                        flow["photo_file_ids"] = []
                        await answer_with_premium(message, f"✅ Данные товара #{p.id} обновлены. Теперь отправь дополнительные фото (до 5 всего) или напиши «Готово».")
                        return
            _current_admin_flow().pop(message.from_user.id, None)




def build_mirror_dispatcher() -> Dispatcher:
    dispatcher = Dispatcher()
    _register_handlers(dispatcher)
    return dispatcher


async def feed_mirror_update(
    dispatcher: Dispatcher,
    client: Bot,
    payload: dict,
    owner_id: int,
    miniapp_url: str,
    flow: dict[int, dict],
    mirror_id: int,
) -> None:
    tokens = (
        _ACTIVE_BOT.set(client),
        _ACTIVE_ADMIN_ID.set(owner_id),
        _ACTIVE_ADMIN_FLOW.set(flow),
        _ACTIVE_MINIAPP_URL.set(miniapp_url),
        _ACTIVE_MIRROR_ID.set(mirror_id),
    )
    try:
        update = Update.model_validate(payload)
        await dispatcher.feed_update(client, update)
    finally:
        _ACTIVE_MIRROR_ID.reset(tokens[4])
        _ACTIVE_MINIAPP_URL.reset(tokens[3])
        _ACTIVE_ADMIN_FLOW.reset(tokens[2])
        _ACTIVE_ADMIN_ID.reset(tokens[1])
        _ACTIVE_BOT.reset(tokens[0])


async def start_bot() -> None:
    global _bot, BOT_USERNAME
    if not BOT_TOKEN:
        log.warning("BOT_TOKEN не задан; polling отключён, API продолжает работу")
        return
    while True:
        client = Bot(token=BOT_TOKEN)
        try:
            me = await client.get_me()
            BOT_USERNAME = me.username
            _bot = client
            dispatcher = Dispatcher()
            _register_handlers(dispatcher)
            log.info("Bot started: @%s", BOT_USERNAME)
            await dispatcher.start_polling(client)
        except asyncio.CancelledError:
            raise
        except (TelegramNetworkError, TelegramServerError) as exc:
            log.warning("Telegram временно недоступен: %s; повтор через 5 секунд", exc)
        except Exception:
            log.exception("Polling завершился с ошибкой")
        finally:
            if _bot is client:
                _bot = None
            await client.session.close()
        await asyncio.sleep(5)
