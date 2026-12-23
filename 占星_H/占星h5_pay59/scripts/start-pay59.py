"""Build the isolated Pay59 backend from the pinned FATE revision and start it locally."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import time
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
FATE = ROOT.parent / "FATE"
if (ROOT.parent.parent / "TH").is_dir():
    FATE = ROOT.parent.parent
    if not (FATE / "TH/.venv/Scripts/python.exe").is_file():
        FATE = FATE.parent / "FATE"
PYTHON = FATE / "TH/.venv/Scripts/python.exe"
PORT = 8059
CONTAINER = "lunamu-pay59-local-postgres"
VOLUME = "lunamu-pay59-local-pgdata"
DATABASE = "lunamu_pay59_local"


def prepare():
    fingerprint = hashlib.sha256()
    for directory in ("integration", "dist", "dist-server"):
        for p in sorted((ROOT / directory).rglob("*")):
            if p.is_file() and "__pycache__" not in p.parts:
                fingerprint.update(str(p.relative_to(ROOT)).encode())
                fingerprint.update(p.read_bytes())
    script = ROOT / "scripts/prepare-zx.py"
    fingerprint.update(script.read_bytes())
    stage = ROOT / ".tmp" / ("local-" + fingerprint.hexdigest()[:12])
    app = stage / "TH"
    if not (stage / ".ready").is_file():
        subprocess.run([sys.executable, "-X", "utf8", str(script), str(stage), "--from-main", str(FATE)], check=True)
        (app / "data").mkdir(exist_ok=True)
        shutil.copy2(FATE / "TH/data/birth-locations.sqlite3", app / "data")
        shutil.copytree(FATE / "TH/node_modules/thai-astrology", app / "node_modules/thai-astrology", dirs_exist_ok=True)
        (stage / ".ready").touch()
    return app


def local_db():
    import psycopg
    def output(*args):
        return subprocess.check_output(["docker", *args], text=True).strip()
    names = output("container", "ls", "-a", "--format", "{{.Names}}").splitlines()
    if CONTAINER not in names:
        # The generated PostgreSQL password stays in the local container environment.
        if VOLUME in output("volume", "ls", "--format", "{{.Name}}").splitlines():
            raise RuntimeError("Pay59 volume already exists without its database container")
        subprocess.run(["docker", "run", "-d", "--name", CONTAINER, "--restart", "unless-stopped",
                        "-e", "POSTGRES_DB=" + DATABASE, "-e", "POSTGRES_PASSWORD",
                        "-p", "127.0.0.1::5432", "-v", VOLUME + ":/var/lib/postgresql/data",
                        "postgres:16-alpine"], env={**os.environ, "POSTGRES_PASSWORD":secrets.token_hex(24)},check=True)
    def inspect():
        return json.loads(output("inspect", CONTAINER))[0]
    info = inspect()
    config = dict(t.split("=",1) for t in info["Config"]["Env"] if "=" in t)
    if config.get("POSTGRES_DB") != DATABASE or not any(m.get("Name")==VOLUME for m in info["Mounts"]):
        raise RuntimeError("Pay59 database does not match the local volume")
    if not info["State"]["Running"]:
        output("start",CONTAINER)
        info=inspect()
    listener, = info["NetworkSettings"]["Ports"]["5432/tcp"]
    if listener["HostIp"] != "127.0.0.1":
        raise RuntimeError("The local Pay59 database must listen on loopback")
    url = "postgresql://postgres:" + quote(config["POSTGRES_PASSWORD"],safe="") + "@127.0.0.1:" + listener["HostPort"] + "/" + DATABASE
    for _ in range(45):
        try:
            with psycopg.connect(url,connect_timeout=2) as db:
                if db.execute("SELECT current_database()").fetchone()[0] == DATABASE:
                    return url
        except psycopg.OperationalError:
            time.sleep(1)
    raise RuntimeError("Local Pay59 database did not start")


def launch(app):
    os.chdir(app)
    sys.path.insert(0,str(app))
    os.environ.pop("ADMIN_ZX_PAY_HOST",None)
    from dotenv import dotenv_values
    import uvicorn
    from alembic import command
    from alembic.config import Config
    from backend.app.config import ProviderConfig, Settings
    from backend.app.life_card_payments import LifeCardPayments, SUNLANDS_LIVE_GATEWAY
    from backend.app.lunamu_product import with_product, AMOUNT_MINOR
    from backend.app.main import create_app

    local = dotenv_values(FATE / "TH/.env")
    # Use a project-only credential without changing the shared FATE settings.
    gateway = dotenv_values(ROOT / ".env.local", interpolate=False, encoding="utf-8-sig")
    if gateway_key := (gateway.get("XINGLUO_API_KEY") or "").strip():
        local.update(OPENAI_API_KEY=gateway_key, OPENAI_BASE_URL="https://43.152.237.42:18444/v1",
                     OPENAI_MODEL="xingluo", LIFE_PREVIEW_OPENAI_MODEL="xingluo", OPENAI_PROXY_URL="")

    def read(name, default=""):
        return (local.get(name) or default).strip()
    writer = ProviderConfig(read("OPENAI_API_KEY"), read("OPENAI_BASE_URL","https://api.openai.com/v1"),
                            read("OPENAI_MODEL"), proxy_url=read("OPENAI_PROXY_URL"),
                            reasoning_effort=read("OPENAI_REASONING_EFFORT"))
    db = local_db()
    origin = f"http://127.0.0.1:{PORT}"
    settings = with_product(Settings(
        database_url=db, providers={"openai":writer}, roxy_enabled=True, lunamu_report_provider="openai",
        admin_username=read("ADMIN_USERNAME"),admin_password_hash=read("ADMIN_PASSWORD_HASH"),
        report_support_username=read("REPORT_SUPPORT_USERNAME"),report_support_password_hash=read("REPORT_SUPPORT_PASSWORD_HASH"),
        roxy_api_key=read("ROXY_API_KEY"),life_preview_openai_model=read("LIFE_PREVIEW_OPENAI_MODEL"),
        life_preview_openai_reasoning_effort=read("LIFE_PREVIEW_OPENAI_REASONING_EFFORT"),
        life_preview_openai_languages=frozenset(filter(None,re.split(r"[,\s]+",read("LIFE_PREVIEW_OPENAI_LANGUAGES")))),
        thai_landing_dir=str(FATE / "western-astrology-h5 4/site"),h5_checkout_enabled=True,
        h5_payment_prepare_enabled=True,sunlands_order_only=True,sunlands_base_url=SUNLANDS_LIVE_GATEWAY,
        sunlands_app_key=read("SUNLANDS_APP_KEY"),sunlands_app_secret=read("SUNLANDS_APP_SECRET"),
        sunlands_order_mobile=read("SUNLANDS_ORDER_MOBILE"),sunlands_order_nation_code=read("SUNLANDS_ORDER_NATION_CODE","86"),
        sunlands_channel_code=read("SUNLANDS_CHANNEL_CODE") or None,
        sunlands_province_id=read("SUNLANDS_PROVINCE_ID"),sunlands_h5_return_url=origin+"/zx/"))
    if not (writer.enabled and settings.roxy_api_key and LifeCardPayments(None,settings).lunamu_checkout_ready):
        raise RuntimeError("Missing local Roxy, OpenAI or Sunlands configuration")
    cfg=Config(str(app / "backend/alembic.ini"))
    cfg.attributes["database_url"]=db
    command.upgrade(cfg,"head")
    print(f"Pay59 {origin}/zx/ | {settings.sunlands_item_no} | THB {AMOUNT_MINOR/100:.2f} | real checkout",flush=True)
    uvicorn.run(create_app(settings),host="127.0.0.1",port=PORT,access_log=False)


if __name__ == "__main__":
    if sys.prefix.lower() != str(PYTHON.parents[1]).lower():
        sys.exit(subprocess.call([str(PYTHON),"-X","utf8",str(Path(__file__).resolve())],cwd=ROOT))
    launch(prepare())
