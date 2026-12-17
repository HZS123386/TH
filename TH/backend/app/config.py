import os
from dataclasses import dataclass, field
from ipaddress import IPv4Interface, IPv4Network
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv
from psycopg.conninfo import conninfo_to_dict


PRIVATE_PREVIEW_NETWORKS = tuple(IPv4Network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
PROVIDER_URLS = {"openai": "https://api.openai.com/v1", "deepseek": "https://api.deepseek.com", "qwen": "",
                 "kimi": "https://api.moonshot.cn/v1", "doubao": "https://ark.cn-beijing.volces.com/api/v3"}


@dataclass
class ProviderConfig:
    key: str = field(default="", repr=False)
    base_url: str = ""
    model: str = ""
    proxy_url: str = field(default="", repr=False)
    reasoning_effort: str = ""

    @classmethod
    def from_mapping(cls, name, env):
        prefix = name.upper()
        return cls(
            key=env.get(f"{prefix}_API_KEY", ""), base_url=env.get(f"{prefix}_BASE_URL", PROVIDER_URLS[name]),
            model=env.get(f"{prefix}_MODEL", ""), proxy_url=env.get(f"{prefix}_PROXY_URL", ""),
            reasoning_effort=env.get(f"{prefix}_REASONING_EFFORT", ""),
        )

    @property
    def enabled(self) -> bool:
        return bool(self.key and self.base_url.startswith("https://") and self.model)


@dataclass
class Settings:
    database_url: str = field(default="", repr=False)
    app_env: str = "development"
    thai_landing_dir: str = ""
    session_hours: int = 168
    default_provider: str = "mock"
    providers: dict[str, ProviderConfig] = field(default_factory=dict)
    embeddings: ProviderConfig = field(default_factory=ProviderConfig)
    chat_per_minute: int = 8
    chat_per_day: int = 200
    fortune_provider: str = "qwen"
    fortune_fallback_provider: str = ""
    life_preview_openai_model: str = ""
    life_preview_openai_reasoning_effort: str = ""
    life_preview_openai_languages: frozenset[str] = frozenset()
    fortune_per_minute: int = 3
    fortune_per_day: int = 12
    fortune_network_per_day: int = 120
    roxy_api_key: str = field(default="", repr=False)
    roxy_enabled: bool = False
    life_astrology_provider: str = "thai"
    h5_natal_provider: str = ""
    h5_gemini_api_key: str = field(default="", repr=False)
    h5_gemini_model: str = "gemini-4-hydrogen"
    life_requests_per_minute: int = 30
    life_generation_concurrency: int = 4
    life_chart_concurrency: int = 4
    bazi_provider: str = "github"
    roxy_per_minute: int = 12
    roxy_per_day: int = 80
    bazi_report_provider: str = "qwen"
    western_report_provider: str = "qwen"
    western_report_model: str = ""
    western_review_enabled: bool = False
    western_review_provider: str = "kimi"
    western_review_model: str = ""
    western_review_fallback_provider: str = ""
    western_review_fallback_model: str = ""
    bazi_reports_per_minute: int = 6
    bazi_reports_per_day: int = 80
    payso_test_merchant_id: str = ""
    payso_test_api_key: str = field(default="", repr=False)
    payso_test_secret_key: str = field(default="", repr=False)
    h5_payment_prepare_enabled: bool = False
    h5_checkout_enabled: bool = False
    sunlands_payment_required: bool = False
    sunlands_order_only: bool = False
    sunlands_base_url: str = "https://api-prod.sunlands.com"
    sunlands_app_key: str = "sunlands_fb_fate"
    sunlands_app_secret: str = field(default="", repr=False)
    sunlands_order_mobile: str = field(default="", repr=False)
    sunlands_order_nation_code: str = "86"
    sunlands_h5_return_url: str = ""
    sunlands_channel_code: str | None = None
    sunlands_item_no: str = "193261112000101"
    sunlands_product_no: str = "1932611120001"
    sunlands_item_title: str = "测试产品包"
    sunlands_province_id: str = ""
    sunlands_merchant_notify_uri: str = ""
    tarot_checkout_enabled: bool = False
    tarot_line_pay_enabled: bool = False
    tarot_prepare_enabled: bool = False
    tarot_payment_test_mode: bool = False
    tarot_local_payment_live: bool = False
    tarot_live_lan_interface: str = ""
    tarot_live_lan_password: str = field(default="", repr=False)
    tarot_local_live_wallet_links: bool = False
    tarot_prepare_percent: int = 100
    tarot_gateway_orders_per_minute: int = 60
    tarot_full_report_test: bool = False
    tarot_staged_test: bool = False
    tarot_report_provider: str = ""
    tarot_static_library_enabled: bool = False
    tarot_internal_visitor_hashes: tuple[str, ...] = ()
    tarot_sunlands_return_url: str = ""
    tarot_sunlands_dev_return_url: str = ""
    tarot_sunlands_item_no: str = ""
    tarot_sunlands_product_no: str = ""
    tarot_sunlands_amount: int = 0
    support_email: str = ""
    admin_zx_host: str = ""
    admin_username: str = ""
    admin_password_hash: str = field(default="", repr=False)
    admin_natal_database_url: str = field(default="", repr=False)
    admin_tarot_line_database_url: str = field(default="", repr=False)
    admin_natal_host: str = ""
    report_support_username: str = ""
    report_support_password_hash: str = field(default="", repr=False)
    tarot_meta_pixel_id: str = "4517930138423951"
    tarot_meta_capi_access_token: str = field(default="", repr=False)
    tarot_unlock_meta_capi_access_token: str = field(default="", repr=False)

    @property
    def tarot_local_payment_isolated(self):
        return self.tarot_payment_test_mode or self.tarot_local_payment_live

    def __post_init__(self):
        lan = self.tarot_live_lan_interface
        if lan or self.tarot_live_lan_password:
            if not self.tarot_local_payment_live or not lan or len(self.tarot_live_lan_password) < 16:
                raise RuntimeError("LAN checkout requires protected local live mode.")
        if self.tarot_payment_test_mode and self.tarot_local_payment_live:
            raise RuntimeError("Choose only one local payment mode.")
        if self.tarot_staged_test or self.tarot_local_payment_isolated:
            connection = conninfo_to_dict(self.database_url)
            name = connection.get("dbname", "")
            local = {"localhost", "127.0.0.1", "::1"}
            if (self.app_env != "development" or not (name == "fate_test" or name.startswith("fate_test_"))
                    or connection.get("host") not in local or connection.get("hostaddr") not in (local | {None})
                    or connection.get("service")):
                raise RuntimeError("Tarot test modes require an isolated local development database.")
        if self.tarot_local_payment_isolated:
            page = urlsplit(self.tarot_sunlands_return_url)
            valid_origin = page.scheme == "http" and page.hostname in {"127.0.0.1", "localhost"}
            if lan:
                interface = IPv4Interface(lan)
                valid_origin = (page.port is not None and 1024 <= page.port <= 65535
                                and self.tarot_sunlands_return_url == f"https://{interface.ip}:{page.port}/tarot/"
                                and any(interface.network.subnet_of(net) for net in PRIVATE_PREVIEW_NETWORKS))
            if (os.environ.get("PGSERVICE") or os.environ.get("PGSERVICEFILE")
                    or os.environ.get("PGHOSTADDR") not in (None, "", "127.0.0.1", "::1")
                    or not self.tarot_checkout_enabled or not self.sunlands_order_only
                    or self.sunlands_payment_required or self.h5_checkout_enabled or self.admin_natal_database_url
                    or self.admin_tarot_line_database_url
                    or self.tarot_meta_capi_access_token or self.tarot_unlock_meta_capi_access_token
                    or self.payso_test_api_key or self.payso_test_secret_key or self.payso_test_merchant_id
                    or self.sunlands_merchant_notify_uri or self.sunlands_h5_return_url or self.tarot_sunlands_dev_return_url
                    or not valid_origin
                    or page.username or page.password or page.path != "/tarot/" or page.query or page.fragment):
                raise RuntimeError("Local payment modes require isolated local settings.")
        if self.tarot_payment_test_mode and (
                self.sunlands_app_secret != "local-payment-test-only" or self.sunlands_app_key != "local_payment_test"):
            raise RuntimeError("Mock local payments require synthetic merchant credentials.")
        if self.tarot_local_payment_live and (
                connection.get("dbname") != "fate_test_tarot_live"
                or self.sunlands_base_url != "https://api-prod.sunlands.com"
                or not self.sunlands_app_secret or not self.sunlands_app_key
                or self.sunlands_app_secret == "local-payment-test-only" or self.sunlands_app_key == "local_payment_test"):
            raise RuntimeError("Live local payments require the dedicated database and real merchant configuration.")

    @classmethod
    def from_env(cls):
        load_dotenv()
        return cls(
            database_url=os.getenv("DATABASE_URL", ""),
            app_env=os.getenv("APP_ENV", "development"),
            thai_landing_dir=os.getenv("THAI_LANDING_DIR", str(Path(__file__).resolve().parents[3] / "western-astrology-h5 4" / "site")),
            session_hours=int(os.getenv("SESSION_HOURS", "168")),
            default_provider=os.getenv("DEFAULT_PROVIDER", "mock"),
            providers={name: ProviderConfig.from_mapping(name, os.environ) for name in PROVIDER_URLS},
            embeddings=ProviderConfig(os.getenv("EMBEDDING_API_KEY", ""), os.getenv("EMBEDDING_BASE_URL", ""), os.getenv("EMBEDDING_MODEL", "")),
            chat_per_minute=max(0, int(os.getenv("CHAT_TURNS_PER_MINUTE", "8"))),
            chat_per_day=max(0, int(os.getenv("CHAT_TURNS_PER_DAY", "200"))),
            fortune_provider=os.getenv("FORTUNE_PROVIDER", "qwen"),
            fortune_fallback_provider=os.getenv("FORTUNE_FALLBACK_PROVIDER", "").lower(),
            life_preview_openai_model=os.getenv("LIFE_PREVIEW_OPENAI_MODEL", "").strip(),
            life_preview_openai_reasoning_effort=os.getenv("LIFE_PREVIEW_OPENAI_REASONING_EFFORT", "").strip(),
            life_preview_openai_languages=frozenset(
                code.strip().lower() for code in os.getenv("LIFE_PREVIEW_OPENAI_LANGUAGES", "").split(",") if code.strip()
            ),
            fortune_per_minute=max(0, int(os.getenv("FORTUNE_REPORTS_PER_MINUTE", "3"))),
            fortune_per_day=max(0, int(os.getenv("FORTUNE_REPORTS_PER_DAY", "12"))),
            fortune_network_per_day=max(0, int(os.getenv("FORTUNE_NETWORK_REPORTS_PER_DAY", "120"))),
            roxy_api_key=os.getenv("ROXY_API_KEY", ""),
            roxy_enabled=os.getenv("ROXY_ENABLED", "false").lower() == "true",
            life_astrology_provider=os.getenv("LIFE_ASTROLOGY_PROVIDER", "thai").lower(),
            h5_natal_provider=os.getenv("H5_NATAL_PROVIDER", "").strip().lower(),
            h5_gemini_api_key=os.getenv("H5_GEMINI_API_KEY", "").strip(),
            h5_gemini_model=os.getenv("H5_GEMINI_MODEL", cls.h5_gemini_model).strip(),
            life_requests_per_minute=max(1, int(os.getenv("LIFE_REQUESTS_PER_MINUTE", "30"))),
            life_generation_concurrency=max(1, min(128, int(os.getenv("LIFE_GENERATION_CONCURRENCY", "4")))),
            life_chart_concurrency=max(1, min(32, int(os.getenv("LIFE_CHART_CONCURRENCY", "4")))),
            bazi_provider=os.getenv("BAZI_PROVIDER", "github"),
            roxy_per_minute=max(0, int(os.getenv("ROXY_REQUESTS_PER_MINUTE", "12"))),
            roxy_per_day=max(0, int(os.getenv("ROXY_REQUESTS_PER_DAY", "80"))),
            bazi_report_provider=os.getenv("BAZI_REPORT_PROVIDER", "qwen"),
            western_report_provider=os.getenv("WESTERN_REPORT_PROVIDER", "qwen"),
            western_report_model=os.getenv("WESTERN_REPORT_MODEL", ""),
            western_review_enabled=os.getenv("WESTERN_REVIEW_ENABLED", "false").lower() == "true",
            western_review_provider=os.getenv("WESTERN_REVIEW_PROVIDER", "kimi"),
            western_review_model=os.getenv("WESTERN_REVIEW_MODEL", ""),
            western_review_fallback_provider=os.getenv("WESTERN_REVIEW_FALLBACK_PROVIDER", ""),
            western_review_fallback_model=os.getenv("WESTERN_REVIEW_FALLBACK_MODEL", ""),
            bazi_reports_per_minute=max(0, int(os.getenv("BAZI_REPORTS_PER_MINUTE", "6"))),
            bazi_reports_per_day=max(0, int(os.getenv("BAZI_REPORTS_PER_DAY", "80"))),
            payso_test_merchant_id=os.getenv("PAYSO_TEST_MERCHANT_ID", ""),
            payso_test_api_key=os.getenv("PAYSO_TEST_API_KEY", ""),
            payso_test_secret_key=os.getenv("PAYSO_TEST_SECRET_KEY", ""),
            h5_payment_prepare_enabled=os.getenv("H5_PAYMENT_PREPARE_ENABLED", "false").lower() == "true",
            h5_checkout_enabled=os.getenv("H5_CHECKOUT_ENABLED", "false").lower() == "true",
            sunlands_payment_required=os.getenv("SUNLANDS_PAYMENT_REQUIRED", "false").lower() == "true",
            sunlands_order_mobile=os.getenv("SUNLANDS_ORDER_MOBILE", ""),
            sunlands_order_nation_code=os.getenv("SUNLANDS_ORDER_NATION_CODE", "86"),
            sunlands_h5_return_url=os.getenv("SUNLANDS_H5_RETURN_URL", ""),
            sunlands_order_only=os.getenv("SUNLANDS_ORDER_ONLY", "false").lower() == "true",
            sunlands_base_url=os.getenv("SUNLANDS_BASE_URL", "https://api-prod.sunlands.com"),
            sunlands_app_key=os.getenv("SUNLANDS_APP_KEY", "sunlands_fb_fate"),
            sunlands_app_secret=os.getenv("SUNLANDS_APP_SECRET", ""),
            sunlands_channel_code=os.getenv("SUNLANDS_CHANNEL_CODE"),
            sunlands_item_no=os.getenv("SUNLANDS_ITEM_NO", "193261112000101"),
            sunlands_product_no=os.getenv("SUNLANDS_PRODUCT_NO", "1932611120001"),
            sunlands_item_title=os.getenv("SUNLANDS_ITEM_TITLE", "测试产品包"),
            sunlands_province_id=os.getenv("SUNLANDS_PROVINCE_ID", ""),
            sunlands_merchant_notify_uri=os.getenv("SUNLANDS_MERCHANT_NOTIFY_URI", ""),
            tarot_checkout_enabled=os.getenv("TAROT_CHECKOUT_ENABLED", "false").lower() == "true",
            tarot_line_pay_enabled=os.getenv("TAROT_LINE_PAY_ENABLED", "false").lower() == "true",
            tarot_prepare_enabled=os.getenv("TAROT_PREPARE_ENABLED", "false").lower() == "true",
            tarot_payment_test_mode=os.getenv("TAROT_PAYMENT_TEST_MODE", "false").lower() == "true",
            tarot_local_payment_live=os.getenv("TAROT_LOCAL_PAYMENT_LIVE", "false").lower() == "true",
            tarot_live_lan_interface=os.getenv("TAROT_LIVE_LAN_INTERFACE", ""),
            tarot_live_lan_password=os.getenv("TAROT_LIVE_LAN_PASSWORD", ""),
            tarot_local_live_wallet_links=os.getenv("TAROT_LOCAL_LIVE_WALLET_LINKS", "false").lower() == "true",
            tarot_prepare_percent=min(100, max(0, int(os.getenv("TAROT_PREPARE_PERCENT", "100")))),
            tarot_gateway_orders_per_minute=max(1, int(os.getenv("TAROT_GATEWAY_ORDERS_PER_MINUTE", "60"))),
            tarot_full_report_test=os.getenv("TAROT_FULL_REPORT_TEST", "false").lower() == "true",
            tarot_staged_test=os.getenv("TAROT_STAGED_TEST", "false").lower() == "true",
            tarot_report_provider=os.getenv("TAROT_REPORT_PROVIDER", "").strip().lower(),
            tarot_static_library_enabled=os.getenv("TAROT_STATIC_LIBRARY_ENABLED", "false").lower() == "true",
            tarot_internal_visitor_hashes=tuple(token.strip().lower() for token in
                                               os.getenv("TAROT_INTERNAL_VISITOR_HASHES", "").split(",") if token.strip()),
            tarot_sunlands_return_url=os.getenv("TAROT_SUNLANDS_RETURN_URL", ""),
            tarot_sunlands_dev_return_url=os.getenv("TAROT_SUNLANDS_DEV_RETURN_URL", ""),
            tarot_sunlands_item_no=os.getenv("TAROT_SUNLANDS_ITEM_NO", ""),
            tarot_sunlands_product_no=os.getenv("TAROT_SUNLANDS_PRODUCT_NO", ""),
            tarot_sunlands_amount=int(os.getenv("TAROT_SUNLANDS_AMOUNT", "0")),
            support_email=os.getenv("FATE_SUPPORT_EMAIL", ""),
            admin_zx_host=os.getenv("ADMIN_ZX_HOST", "").strip().lower(),
            admin_username=os.getenv("ADMIN_USERNAME", ""),
            admin_password_hash=os.getenv("ADMIN_PASSWORD_HASH", ""),
            admin_natal_database_url=os.getenv("ADMIN_NATAL_DATABASE_URL", ""),
            admin_tarot_line_database_url=os.getenv("ADMIN_TAROT_LINE_DATABASE_URL", ""),
            admin_natal_host=os.getenv("ADMIN_NATAL_HOST", "").strip().lower(),
            report_support_username=os.getenv("REPORT_SUPPORT_USERNAME", ""),
            report_support_password_hash=os.getenv("REPORT_SUPPORT_PASSWORD_HASH", ""),
            tarot_meta_pixel_id=os.getenv("TAROT_META_PIXEL_ID", "4517930138423951").strip(),
            tarot_meta_capi_access_token=os.getenv("TAROT_META_CAPI_ACCESS_TOKEN", "").strip(),
            tarot_unlock_meta_capi_access_token=os.getenv("TAROT_UNLOCK_META_CAPI_ACCESS_TOKEN", "").strip(),
        )
