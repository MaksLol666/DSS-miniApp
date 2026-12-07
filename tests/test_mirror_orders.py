import os
import unittest
from unittest.mock import AsyncMock, patch

from cryptography.fernet import Fernet

os.environ.setdefault("MIRROR_ENCRYPTION_KEY", Fernet.generate_key().decode("ascii"))

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import api
from database.models import (
    Base, CartItem, Category, ClubAccount, ClubTransaction, Mirror,
    MirrorOwner, Order, OrderItem, Product, User,
)
from mirrors.security import encrypt_bot_token



class MirrorOrderFlowTests(unittest.IsolatedAsyncioTestCase):
    def test_primary_admin_identity_works_inside_mirror_context(self):
        from types import SimpleNamespace
        mirror_token = api.bot._ACTIVE_MIRROR_ID.set(987654)
        try:
            self.assertTrue(api.bot._is_root_admin(SimpleNamespace(
                from_user=SimpleNamespace(id=api.bot.ADMIN_ID)
            )))
            self.assertFalse(api.bot._is_root_admin(SimpleNamespace(
                from_user=SimpleNamespace(id=api.bot.ADMIN_ID + 1)
            )))
        finally:
            api.bot._ACTIVE_MIRROR_ID.reset(mirror_token)

    async def asyncSetUp(self):
        self.engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with self.engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        self.sessions = async_sessionmaker(self.engine, expire_on_commit=False)
        self.original_session_local = api.SessionLocal
        api.SessionLocal = self.sessions

        self.checkout_patches = [
            patch.object(api, "_ensure_product_released", new=AsyncMock()),
            patch.object(api, "_promo_codes", new=AsyncMock(return_value=[])),
            patch.object(api, "_club_config", new=AsyncMock(return_value={
                "economy": {"order_dcp": 100, "first_order_dcp": 200, "order_sp": 0}
            })),
            patch("mirrors.runtime.send_mirror_admin", new=AsyncMock()),
            patch("mirrors.runtime.send_mirror_message", new=AsyncMock()),
            patch.object(api.bot, "notify_admin", new=AsyncMock(return_value=True)),
            patch.object(api, "_award_season_points", new=AsyncMock(return_value=0)),
            patch.object(api, "_sync_club_activity", new=AsyncMock(return_value=[])),
        ]
        for item in self.checkout_patches:
            item.start()

        async with self.sessions() as session:
            owner = User(id=810001, username="mirror-owner", first_purchase_done=True)
            buyer = User(id=810002, username="mirror-buyer", first_purchase_done=True)
            second_buyer = User(id=810003, username="second-buyer", first_purchase_done=True)
            mirror = Mirror(
                telegram_bot_id=810010,
                username="order_flow_test_mirror",
                token_encrypted=encrypt_bot_token("123456789:TEST_MIRROR_TOKEN"),
                status="active",
            )
            category = Category(name="Тестовая категория")
            session.add_all([owner, buyer, second_buyer, mirror, category])
            await session.flush()
            session.add(MirrorOwner(mirror_id=mirror.id, user_id=owner.id, role="owner"))
            product = Product(
                category_id=category.id, number=1, brand="Test", flavor="Shared stock",
                description="", price=100, in_stock=True, stock_qty=1,
            )
            session.add(product)
            await session.flush()
            session.add_all([
                CartItem(user_id=buyer.id, mirror_id=mirror.id, product_id=product.id, quantity=1),
                CartItem(user_id=second_buyer.id, mirror_id=mirror.id, product_id=product.id, quantity=1),
            ])
            await session.commit()
            self.owner_id, self.buyer_id, self.second_buyer_id = owner.id, buyer.id, second_buyer.id
            self.mirror_id, self.product_id = mirror.id, product.id

    async def asyncTearDown(self):
        for item in reversed(self.checkout_patches):
            item.stop()
        api.SessionLocal = self.original_session_local
        await self.engine.dispose()

    async def test_mirror_order_notifies_primary_dss_admin(self):
        await api.checkout(api.CheckoutInput(delivery_type="pickup"), {
            "id": self.buyer_id, "username": "mirror-buyer", "mirror_id": self.mirror_id,
        })
        central_notify = self.checkout_patches[7].new
        central_notify.assert_awaited_once()
        args = central_notify.await_args.args
        self.assertIn("/orders в основном DSS-боте", args[0])
        self.assertIsInstance(args[1], int)

    async def test_primary_admin_can_process_mirror_order(self):
        async with self.sessions() as session:
            order = Order(
                user_id=self.buyer_id, mirror_id=self.mirror_id, total=100,
                status="accepted", delivery_type="pickup",
            )
            session.add(order)
            await session.flush()
            order_id = order.id
            await session.commit()

        result = await api._set_order_status(
            order_id, "assembling", actor_id=999999,
            enforce_mirror_scope=False,
        )
        self.assertEqual(result["status"], "assembling")
        async with self.sessions() as session:
            order = await session.get(Order, order_id)
            self.assertEqual(order.status, "assembling")

    async def test_activation_creation_reward_is_credited_once(self):
        with patch.object(api, "configure_webhook", new=AsyncMock(return_value=(
            "test-webhook-secret", "test-webhook-secret-hash"
        ))):
            first_activation = await api._activate_mirror(
                self.mirror_id, self.owner_id, award_creation=True,
            )
            second_activation = await api._activate_mirror(
                self.mirror_id, self.owner_id, award_creation=True,
            )

        self.assertTrue(first_activation)
        self.assertTrue(second_activation)
        async with self.sessions() as session:
            account = await session.get(ClubAccount, self.owner_id)
            transactions = (await session.execute(
                select(ClubTransaction).where(
                    ClubTransaction.user_id == self.owner_id,
                    ClubTransaction.event_key == f"mirror:create:{self.mirror_id}",
                )
            )).scalars().all()
            mirror = await session.get(Mirror, self.mirror_id)
            self.assertEqual(mirror.status, "active")
            self.assertEqual(account.balance, 1000)
            self.assertEqual(account.lifetime_earned, 1000)
            self.assertEqual(len(transactions), 1)
            self.assertEqual(transactions[0].mirror_id, self.mirror_id)

    async def test_shared_stock_and_mirror_rewards_after_completed_order(self):
        checkout_data = api.CheckoutInput(delivery_type="pickup")
        order_result = await api.checkout(checkout_data, {
            "id": self.buyer_id, "username": "mirror-buyer", "mirror_id": self.mirror_id,
        })
        order_id = order_result["id"]
        self.assertEqual(order_result["status"], "accepted")

        async with self.sessions() as session:
            product = await session.get(Product, self.product_id)
            self.assertEqual(product.stock_qty, 0)
            self.assertFalse(product.in_stock)
            order = await session.get(Order, order_id)
            self.assertEqual(order.mirror_id, self.mirror_id)

        with self.assertRaises(HTTPException) as unavailable:
            await api.checkout(checkout_data, {
                "id": self.second_buyer_id, "username": "second-buyer", "mirror_id": self.mirror_id,
            })
        self.assertEqual(unavailable.exception.status_code, 409)

        async with self.sessions() as session:
            product = await session.get(Product, self.product_id)
            remaining_cart = (await session.execute(
                select(CartItem).where(CartItem.user_id == self.second_buyer_id)
            )).scalars().all()
            self.assertEqual(product.stock_qty, 0)
            self.assertEqual(len(remaining_cart), 1)
            self.assertFalse(remaining_cart[0].reserved)

        await api._set_order_status(
            order_id, "assembling", actor_id=self.owner_id,
            expected_mirror_id=self.mirror_id, enforce_mirror_scope=True,
        )
        await api._set_order_status(
            order_id, "assembled", actor_id=self.owner_id,
            expected_mirror_id=self.mirror_id, enforce_mirror_scope=True,
        )
        await api._set_order_status(
            order_id, "completed", actor_id=self.owner_id,
            expected_mirror_id=self.mirror_id, enforce_mirror_scope=True,
        )

        async with self.sessions() as session:
            buyer_account = await session.get(ClubAccount, self.buyer_id)
            owner_account = await session.get(ClubAccount, self.owner_id)
            self.assertEqual(buyer_account.balance, 100)
            self.assertEqual(owner_account.balance, 50)
            owner_transactions = (await session.execute(
                select(ClubTransaction).where(
                    ClubTransaction.user_id == self.owner_id,
                    ClubTransaction.event_key == f"mirror:order:{self.mirror_id}:{order_id}:owner_reward",
                )
            )).scalars().all()
            self.assertEqual(len(owner_transactions), 1)
            self.assertEqual(owner_transactions[0].mirror_id, self.mirror_id)

    async def test_rejected_order_restores_shared_stock_once(self):
        async with self.sessions() as session:
            product = await session.get(Product, self.product_id)
            product.stock_qty = 0
            product.in_stock = False
            order = Order(
                user_id=self.buyer_id, mirror_id=self.mirror_id, total=200,
                status="accepted", delivery_type="pickup",
            )
            session.add(order)
            await session.flush()
            session.add(OrderItem(
                order_id=order.id, product_id=self.product_id, price=100, quantity=2,
                brand_snapshot="Test", flavor_snapshot="Shared stock",
            ))
            order_id = order.id
            await session.commit()

        await api._set_order_status(
            order_id, "rejected", actor_id=self.owner_id,
            expected_mirror_id=self.mirror_id, enforce_mirror_scope=True,
        )
        async with self.sessions() as session:
            product = await session.get(Product, self.product_id)
            self.assertEqual(product.stock_qty, 2)
            self.assertTrue(product.in_stock)

        with self.assertRaises(HTTPException) as duplicate:
            await api._set_order_status(
                order_id, "rejected", actor_id=self.owner_id,
                expected_mirror_id=self.mirror_id, enforce_mirror_scope=True,
            )
        self.assertEqual(duplicate.exception.status_code, 409)
        async with self.sessions() as session:
            product = await session.get(Product, self.product_id)
            self.assertEqual(product.stock_qty, 2)


if __name__ == "__main__":
    unittest.main()
