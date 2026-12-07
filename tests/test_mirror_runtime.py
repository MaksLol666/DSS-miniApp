import asyncio
import os
import unittest

from cryptography.fernet import Fernet

os.environ.setdefault("MIRROR_ENCRYPTION_KEY", Fernet.generate_key().decode("ascii"))

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from database.models import Base, Mirror, MirrorOwner, User
import mirrors.runtime as runtime
from mirrors.security import (
    decrypt_bot_token,
    encrypt_bot_token,
    hash_webhook_secret,
    verify_webhook_secret,
)


class MirrorSecurityTests(unittest.TestCase):
    def test_token_encryption_round_trip(self):
        token = "123456789:TEST_TOKEN_MUST_NEVER_BE_STORED_PLAINTEXT"
        encrypted = encrypt_bot_token(token)
        self.assertNotEqual(encrypted, token)
        self.assertEqual(decrypt_bot_token(encrypted), token)

    def test_webhook_secret_comparison(self):
        secret = "mirror-webhook-secret"
        digest = hash_webhook_secret(secret)
        self.assertTrue(verify_webhook_secret(secret, digest))
        self.assertFalse(verify_webhook_secret("wrong-secret", digest))
        self.assertFalse(verify_webhook_secret("", digest))
        self.assertFalse(verify_webhook_secret(secret, None))


class MirrorRuntimeLifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with self.engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        self.sessions = async_sessionmaker(self.engine, expire_on_commit=False)
        self.original_session_factory = runtime.SessionLocal
        runtime.SessionLocal = self.sessions

    async def asyncTearDown(self):
        runtime.SessionLocal = self.original_session_factory
        await self.engine.dispose()

    async def test_only_active_mirrors_can_load_runtime_credentials(self):
        encrypted = encrypt_bot_token("123456789:TEST_TOKEN")
        async with self.sessions() as session:
            owner = User(id=700001, username="mirror-owner")
            active = Mirror(
                telegram_bot_id=700002,
                username="active_test_mirror",
                token_encrypted=encrypted,
                status="active",
            )
            disabled = Mirror(
                telegram_bot_id=700003,
                username="disabled_test_mirror",
                token_encrypted=encrypted,
                status="disabled",
            )
            session.add_all([owner, active, disabled])
            await session.flush()
            session.add_all([
                MirrorOwner(mirror_id=active.id, user_id=owner.id, role="owner"),
                MirrorOwner(mirror_id=disabled.id, user_id=owner.id, role="owner"),
            ])
            active_id, disabled_id = active.id, disabled.id
            await session.commit()

        token, owner_id = await runtime._load_runtime_data(active_id)
        self.assertEqual(token, "123456789:TEST_TOKEN")
        self.assertEqual(owner_id, 700001)

        with self.assertRaises(RuntimeError):
            await runtime._load_runtime_data(disabled_id)


if __name__ == "__main__":
    unittest.main()
