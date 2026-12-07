from pathlib import Path

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from config import DB_URL
from database.models import Base

if DB_URL.startswith("sqlite"):
    Path("data").mkdir(parents=True, exist_ok=True)

engine = create_async_engine(
    DB_URL,
    echo=False,
    pool_pre_ping=True,
    connect_args={"timeout": 30} if DB_URL.startswith("sqlite") else {},
)
SessionLocal = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


async def init_db() -> None:
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
        if DB_URL.startswith("sqlite"):
            migrations = {
                "products": {
                    "public_release_at": "DATETIME",
                    "rank_release_dates": "TEXT NOT NULL DEFAULT '{}'",
                },
                "club_accounts": {
                    "referrals_adjustment": "INTEGER NOT NULL DEFAULT 0",
                },
                "club_task_configs": {
                    "min_level": "VARCHAR(16) NOT NULL DEFAULT 'MEMBER'",
                    "secret": "INTEGER NOT NULL DEFAULT 0",
                },
                "club_cosmetics": {
                    "requirement_level": "VARCHAR(16) NOT NULL DEFAULT 'MEMBER'",
                    "image_url": "VARCHAR(512) NOT NULL DEFAULT ''",
                },
                "support_tickets": {
                    "user_message_ids": "TEXT NOT NULL DEFAULT '[]'",
                    "admin_message_ids": "TEXT NOT NULL DEFAULT '[]'",
                    "user_bot_message_ids": "TEXT NOT NULL DEFAULT '[]'",
                    "admin_bot_message_ids": "TEXT NOT NULL DEFAULT '[]'",
                },
                "orders": {"mirror_id": "INTEGER"},
                "cart_items": {"mirror_id": "INTEGER"},
                "cart_promos": {"mirror_id": "INTEGER"},
                "club_transactions": {"mirror_id": "INTEGER"},
            }
            for table, columns_to_add in migrations.items():
                result = await connection.exec_driver_sql(f"PRAGMA table_info({table})")
                existing_columns = {row[1] for row in result.fetchall()}
                for column, sql_type in columns_to_add.items():
                    if column not in existing_columns:
                        await connection.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {column} {sql_type}")
            result = await connection.exec_driver_sql("PRAGMA table_info(products)")
            columns = {row[1] for row in result.fetchall()}
            if "stock_qty" not in columns:
                await connection.exec_driver_sql("ALTER TABLE products ADD COLUMN stock_qty INTEGER NOT NULL DEFAULT 1")
            if "image_urls" not in columns:
                await connection.exec_driver_sql("ALTER TABLE products ADD COLUMN image_urls VARCHAR(4096) NOT NULL DEFAULT '[]'")
            if "cost_price" not in columns:
                await connection.exec_driver_sql("ALTER TABLE products ADD COLUMN cost_price FLOAT")
            await connection.exec_driver_sql("UPDATE products SET stock_qty = CASE WHEN in_stock = 1 THEN 1 ELSE 0 END WHERE stock_qty IS NULL OR stock_qty < 0")
            for table in ("cart_items", "order_items"):
                result = await connection.exec_driver_sql(f"PRAGMA table_info({table})")
                columns = {row[1] for row in result.fetchall()}
                if "quantity" not in columns:
                    await connection.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1")
                await connection.exec_driver_sql(f"UPDATE {table} SET quantity = 1 WHERE quantity IS NULL OR quantity < 1")
            result = await connection.exec_driver_sql("PRAGMA table_info(order_items)")
            order_item_columns = {row[1] for row in result.fetchall()}
            for column, sql_type in (("cost_price_snapshot", "FLOAT"), ("brand_snapshot", "VARCHAR(64)"), ("flavor_snapshot", "VARCHAR(64)")):
                if column not in order_item_columns:
                    await connection.exec_driver_sql(f"ALTER TABLE order_items ADD COLUMN {column} {sql_type}")
            result = await connection.exec_driver_sql("PRAGMA table_info(promocodes)")
            promo_columns = {row[1] for row in result.fetchall()}
            promo_migrations = (
                ("target_type", "VARCHAR(16) NOT NULL DEFAULT 'all'"),
                ("target_id", "INTEGER"),
                ("min_order", "FLOAT NOT NULL DEFAULT 0"),
                ("starts_at", "DATETIME"),
                ("expires_at", "DATETIME"),
            )
            for column, sql_type in promo_migrations:
                if column not in promo_columns:
                    await connection.exec_driver_sql(f"ALTER TABLE promocodes ADD COLUMN {column} {sql_type}")
            result = await connection.exec_driver_sql("PRAGMA table_info(orders)")
            order_columns = {row[1] for row in result.fetchall()}
            if "status" in order_columns:
                await connection.exec_driver_sql("UPDATE orders SET status = 'accepted' WHERE status = 'pending'")
                await connection.exec_driver_sql("UPDATE orders SET status = 'completed' WHERE status = 'approved'")
                await connection.exec_driver_sql("""
                    INSERT INTO order_status_history (order_id, status, changed_by, note)
                    SELECT o.id, o.status, NULL, 'Исторический статус'
                    FROM orders o
                    WHERE NOT EXISTS (
                        SELECT 1 FROM order_status_history h WHERE h.order_id = o.id
                    )
                """)

            result = await connection.exec_driver_sql("PRAGMA table_info(reviews)")
            review_columns = {row[1] for row in result.fetchall()}
            if "status" not in review_columns:
                await connection.exec_driver_sql("ALTER TABLE reviews ADD COLUMN status VARCHAR(16) NOT NULL DEFAULT 'pending'")

        else:
            postgres_migrations = [
                "ALTER TABLE club_cosmetics ADD COLUMN IF NOT EXISTS image_url VARCHAR(512) NOT NULL DEFAULT ''",
                "ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS user_message_ids TEXT NOT NULL DEFAULT '[]'",
                "ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS admin_message_ids TEXT NOT NULL DEFAULT '[]'",
                "ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS user_bot_message_ids TEXT NOT NULL DEFAULT '[]'",
                "ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS admin_bot_message_ids TEXT NOT NULL DEFAULT '[]'",
                "ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_qty INTEGER NOT NULL DEFAULT 1",
                "ALTER TABLE products ADD COLUMN IF NOT EXISTS image_urls VARCHAR(4096) NOT NULL DEFAULT '[]'",
                "ALTER TABLE products ADD COLUMN IF NOT EXISTS cost_price FLOAT",
                "ALTER TABLE products ADD COLUMN IF NOT EXISTS public_release_at TIMESTAMP",
                "ALTER TABLE products ADD COLUMN IF NOT EXISTS rank_release_dates TEXT NOT NULL DEFAULT '{}'",
                "ALTER TABLE cart_items ADD COLUMN IF NOT EXISTS quantity INTEGER NOT NULL DEFAULT 1",
                "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS quantity INTEGER NOT NULL DEFAULT 1",
                "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cost_price_snapshot FLOAT",
                "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS brand_snapshot VARCHAR(64)",
                "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS flavor_snapshot VARCHAR(64)",
                "ALTER TABLE promocodes ADD COLUMN IF NOT EXISTS target_type VARCHAR(16) NOT NULL DEFAULT 'all'",
                "ALTER TABLE promocodes ADD COLUMN IF NOT EXISTS target_id INTEGER",
                "ALTER TABLE promocodes ADD COLUMN IF NOT EXISTS min_order FLOAT NOT NULL DEFAULT 0",
                "ALTER TABLE promocodes ADD COLUMN IF NOT EXISTS starts_at TIMESTAMP",
                "ALTER TABLE promocodes ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP",
                "ALTER TABLE reviews ADD COLUMN IF NOT EXISTS status VARCHAR(16) NOT NULL DEFAULT 'pending'",
                "ALTER TABLE orders ADD COLUMN IF NOT EXISTS mirror_id INTEGER",
                "ALTER TABLE cart_items ADD COLUMN IF NOT EXISTS mirror_id INTEGER",
                "ALTER TABLE cart_promos ADD COLUMN IF NOT EXISTS mirror_id INTEGER",
                "ALTER TABLE club_transactions ADD COLUMN IF NOT EXISTS mirror_id INTEGER",
            ]
            for statement in postgres_migrations:
                await connection.exec_driver_sql(statement)
            await connection.exec_driver_sql(
                "UPDATE cart_items SET quantity = 1 WHERE quantity IS NULL OR quantity < 1"
            )
            await connection.exec_driver_sql(
                "UPDATE order_items SET quantity = 1 WHERE quantity IS NULL OR quantity < 1"
            )
            await connection.exec_driver_sql("UPDATE orders SET status = 'accepted' WHERE status = 'pending'")
            await connection.exec_driver_sql("UPDATE orders SET status = 'completed' WHERE status = 'approved'")
            await connection.exec_driver_sql("""
                INSERT INTO order_status_history (order_id, status, changed_by, note)
                SELECT o.id, o.status, NULL, 'Исторический статус'
                FROM orders o
                WHERE NOT EXISTS (
                    SELECT 1 FROM order_status_history h WHERE h.order_id = o.id
                )
            """)
        # Merge legacy duplicate cart rows before enforcing one row per product/user.
        duplicate_groups = await connection.execute(text("""
            SELECT user_id, product_id, MIN(id) AS keep_id, SUM(quantity) AS total_quantity
            FROM cart_items
            GROUP BY user_id, product_id
            HAVING COUNT(*) > 1
        """))
        for user_id, product_id, keep_id, total_quantity in duplicate_groups.fetchall():
            await connection.execute(
                text("UPDATE cart_items SET quantity = :quantity WHERE id = :keep_id"),
                {"quantity": int(total_quantity or 1), "keep_id": int(keep_id)}
            )
            await connection.execute(
                text("DELETE FROM cart_items WHERE user_id = :user_id AND product_id = :product_id AND id != :keep_id"),
                {"user_id": int(user_id), "product_id": int(product_id), "keep_id": int(keep_id)}
            )
        await connection.exec_driver_sql(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_cart_items_user_product ON cart_items(user_id, product_id)"
        )
        await connection.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_orders_mirror_id ON orders(mirror_id)")
        await connection.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_cart_items_mirror_id ON cart_items(mirror_id)")
        await connection.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_cart_promos_mirror_id ON cart_promos(mirror_id)")
        await connection.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_club_transactions_mirror_id ON club_transactions(mirror_id)")
        await connection.execute(text(
            "INSERT INTO mirror_settings (key, value) VALUES "
            "('enabled', '1'), ('min_rank', 'PREMIUM'), "
            "('creation_reward', '1000'), ('order_reward', '50') "
            "ON CONFLICT(key) DO NOTHING"
        ))
