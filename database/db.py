from pathlib import Path

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from config import DB_URL
from database.models import Base

if not DB_URL.startswith("sqlite+"):
    raise RuntimeError("DSS supports SQLite only. Set DB_URL to sqlite+aiosqlite:///data/shop.db")
Path("data").mkdir(parents=True, exist_ok=True)

engine = create_async_engine(
    DB_URL,
    echo=False,
    pool_pre_ping=True,
    connect_args={"timeout": 30},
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
                "cart_club_redemptions": {"mirror_id": "INTEGER"},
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


        # Rebuild legacy cart tables whose old unique constraints ignored mirror_id.
        # Existing records remain attached to the primary DSS (mirror_id NULL).
        for table, create_sql, insert_sql, legacy_indexes in [
            (
                "cart_items",
                """CREATE TABLE cart_items (
                    id INTEGER PRIMARY KEY,
                    user_id BIGINT NOT NULL,
                    mirror_id INTEGER REFERENCES mirrors(id),
                    product_id INTEGER NOT NULL REFERENCES products(id),
                    reserved BOOLEAN NOT NULL DEFAULT 0,
                    quantity INTEGER NOT NULL DEFAULT 1
                )""",
                "INSERT INTO cart_items (id, user_id, mirror_id, product_id, reserved, quantity) "
                "SELECT id, user_id, mirror_id, product_id, reserved, quantity FROM cart_items_legacy_mirror",
                {"uq_cart_items_user_product"},
            ),
            (
                "cart_promos",
                """CREATE TABLE cart_promos (
                    id INTEGER PRIMARY KEY,
                    user_id BIGINT NOT NULL,
                    mirror_id INTEGER REFERENCES mirrors(id),
                    code VARCHAR(16) NOT NULL REFERENCES promocodes(code),
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )""",
                "INSERT INTO cart_promos (id, user_id, mirror_id, code, created_at) "
                "SELECT id, user_id, mirror_id, code, created_at FROM cart_promos_legacy_mirror",
                {"uq_cart_promos_user_code"},
            ),
        ]:
            index_rows = (await connection.exec_driver_sql(f"PRAGMA index_list({table})")).fetchall()
            needs_rebuild = False
            for index_row in index_rows:
                index_name = index_row[1]
                index_cols = [row[2] for row in (await connection.exec_driver_sql(
                    f"PRAGMA index_info('{index_name}')"
                )).fetchall()]
                if index_row[2] and (
                    index_name in legacy_indexes
                    or (table == "cart_items" and index_cols == ["user_id", "product_id"])
                    or (table == "cart_promos" and index_cols == ["user_id", "code"])
                ):
                    needs_rebuild = True
                    break
            if needs_rebuild:
                await connection.exec_driver_sql(f"ALTER TABLE {table} RENAME TO {table}_legacy_mirror")
                await connection.exec_driver_sql(create_sql)
                await connection.exec_driver_sql(insert_sql)
                await connection.exec_driver_sql(f"DROP TABLE {table}_legacy_mirror")

        redemption_columns = {
            row[1] for row in (await connection.exec_driver_sql(
                "PRAGMA table_info(cart_club_redemptions)"
            )).fetchall()
        }
        if "id" not in redemption_columns:
            await connection.exec_driver_sql(
                "ALTER TABLE cart_club_redemptions RENAME TO cart_club_redemptions_legacy_mirror"
            )
            await connection.exec_driver_sql("""
                CREATE TABLE cart_club_redemptions (
                    id INTEGER PRIMARY KEY,
                    user_id BIGINT NOT NULL,
                    mirror_id INTEGER REFERENCES mirrors(id),
                    points INTEGER NOT NULL DEFAULT 0,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            """)
            await connection.exec_driver_sql("""
                INSERT INTO cart_club_redemptions (user_id, mirror_id, points, updated_at)
                SELECT user_id, NULL, points, updated_at FROM cart_club_redemptions_legacy_mirror
            """)
            await connection.exec_driver_sql("DROP TABLE cart_club_redemptions_legacy_mirror")

        # Merge legacy duplicate cart rows before enforcing one row per product/user.

        duplicate_groups = await connection.execute(text("""
            SELECT user_id, COALESCE(mirror_id, 0) AS mirror_key, product_id,
                   MIN(id) AS keep_id, SUM(quantity) AS total_quantity
            FROM cart_items
            GROUP BY user_id, COALESCE(mirror_id, 0), product_id
            HAVING COUNT(*) > 1
        """))
        for user_id, mirror_key, product_id, keep_id, total_quantity in duplicate_groups.fetchall():
            await connection.execute(
                text("UPDATE cart_items SET quantity = :quantity WHERE id = :keep_id"),
                {"quantity": int(total_quantity or 1), "keep_id": int(keep_id)}
            )
            await connection.execute(
                text("""
                    DELETE FROM cart_items
                    WHERE user_id = :user_id AND product_id = :product_id
                      AND COALESCE(mirror_id, 0) = :mirror_key AND id != :keep_id
                """),
                {"user_id": int(user_id), "product_id": int(product_id),
                 "mirror_key": int(mirror_key), "keep_id": int(keep_id)}
            )
        await connection.exec_driver_sql(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_cart_items_user_mirror_product "
            "ON cart_items(user_id, COALESCE(mirror_id, 0), product_id)"
        )
        await connection.exec_driver_sql(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_cart_promos_user_mirror_code "
            "ON cart_promos(user_id, COALESCE(mirror_id, 0), code)"
        )
        await connection.exec_driver_sql(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_cart_club_redemption_user_mirror "
            "ON cart_club_redemptions(user_id, COALESCE(mirror_id, 0))"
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
