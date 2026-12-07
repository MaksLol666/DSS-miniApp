import os
from dotenv import load_dotenv

load_dotenv()


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)).strip())
    except (TypeError, ValueError):
        return default


BOT_TOKEN = os.getenv("BOT_TOKEN", "").strip()
ADMIN_ID = _int_env("ADMIN_ID", 0)
# The default must match the currently working Bothost domain.
MINIAPP_URL = os.getenv("MINIAPP_URL", "https://dss-mm-shop.bothost.tech/").strip().rstrip("/")
# Keep the same relative database path as the original project to preserve data.
DB_URL = os.getenv("DB_URL", "sqlite+aiosqlite:///data/shop.db").strip()
if not DB_URL.startswith("sqlite+"):
    raise RuntimeError("DSS supports SQLite only. Configure DB_URL=sqlite+aiosqlite:///data/shop.db")
CATEGORIES = ["Жижа", "Устройства", "Одноразки", "Снюс", "Пластинки", "Расходники", "Наборы"]
REFERRAL_BONUS_PERCENT = 15
REFERRAL_MILESTONE = 10
REFERRAL_MILESTONE_DISCOUNT = 10
MAX_PROMOS_PER_ORDER = 2
DELIVERY_PRICE = 500
REVIEWS_CHANNEL_ID = os.getenv("REVIEWS_CHANNEL_ID", "-1004357829679").strip()
REVIEWS_CHANNEL_USERNAME = os.getenv("REVIEWS_CHANNEL_USERNAME", "@OTZOV_DSS").strip()

# DSS MIRRORS: token encryption key (Fernet) and public webhook origin.
MIRROR_ENCRYPTION_KEY = os.getenv("MIRROR_ENCRYPTION_KEY", "").strip()
MIRROR_WEBHOOK_BASE_URL = os.getenv("MIRROR_WEBHOOK_BASE_URL", "").strip().rstrip("/") or MINIAPP_URL
