"""Run over SSH on the FATE host. Only this project's Compose stack is updated."""

import fcntl
import ipaddress
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit


ROOT = Path("/opt/lunamu-zx-pay59")
SHARED = ROOT / "shared"
GATEWAY = "astro-life-gateway"
DOMAIN = "fateastro.top"
COMPOSE = ["docker", "compose", "-p", "lunamu-zx-pay59"]
UP = [*COMPOSE, "up", "-d", "--no-build", "--wait", "--wait-timeout", "100"]


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def inspect(container, field):
    return subprocess.check_output(["docker", "inspect", "-f", field, container], text=True).strip()


def runtime_image():
    # The shared service can have a versioned container name during a rollout.
    images = subprocess.check_output(
        ["docker", "ps", "--filter", "network=ipplay_default", "--format", "{{.Image}}"], text=True)
    candidates = {name for name in images.splitlines() if name.startswith("astro-life-report:")}
    if len(candidates) == 1:
        return candidates.pop()
    current = Path("/opt/astro-life-report/current").resolve(strict=True)
    active = "astro-life-report:" + current.name
    if active not in candidates:
        raise RuntimeError("Could not identify the active FATE runtime image")
    return active


def verify_settings():
    config = (SHARED / "runtime.env").read_text().splitlines()
    databases = [urlsplit(s.partition("=")[2]) for s in config if s.startswith("DATABASE_URL=")]
    if len(databases) != 1 or (databases[0].hostname, databases[0].path) != ("pay59-db", "/lunamu_pay59"):
        raise RuntimeError("Refusing migration outside the dedicated project database")
    returns = [s.partition("=")[2] for s in config if s.startswith("SUNLANDS_H5_RETURN_URL=")]
    if returns != [f"https://{DOMAIN}/zx/"]:
        raise RuntimeError("Invalid Pay59 payment return URL")


def check_app():
    for path in ("/health", "/zx/index.html", "/studio/", "/api/landing/config",
                 "/admin/", "/admin/admin.js", "/admin/monitor.js", "/admin/monitor.css"):
        run("docker", "exec", GATEWAY, "wget", "-q", "-T", "8", "-O", "/dev/null",
            "http://lunamu-zx-pay59:8000" + path)


def publish(version):
    if not re.fullmatch(r"[0-9]{8}-[0-9]{6}-[0-9a-f]{6}", version):
        raise ValueError("Invalid release name")
    release = ROOT / "releases" / version
    current = ROOT / "current"
    previous = current.resolve() if current.is_symlink() else None
    os.chdir(release)
    verify_settings()
    gateway = ipaddress.ip_address(inspect(GATEWAY, "{{.NetworkSettings.Networks.ipplay_default.IPAddress}}"))
    runtime = runtime_image()
    Path(".env").write_text(f"PAY59_RELEASE={version}\nPAY59_GATEWAY_IP={gateway}\n")
    run(*COMPOSE, "config", "--quiet")
    log = ROOT / "backups" / (version + ".log")
    print("Building image, server log:", log, flush=True)
    with log.open("ab") as output:
        run("docker", "build", "--build-arg", f"RUNTIME_IMAGE={runtime}",
            "-t", f"lunamu-zx-pay59:{version}", ".", stdout=output, stderr=subprocess.STDOUT)
    run(*UP, "pay59-db")
    # Check the volume as the unprivileged web user before migrating or replacing the app.
    with log.open("ab") as output:
        run(*COMPOSE, "run", "--rm", "--no-deps", "-T", "web", "python", "-c",
            "from h5_admin.pay59_media import private_path; from zoneinfo import ZoneInfo; "
            "from tempfile import TemporaryFile; import os; "
            "p=private_path().parent; assert p.stat().st_uid == os.getuid() and p.stat().st_mode & 0o077 == 0; "
            "TemporaryFile(dir=p).close(); ZoneInfo('Asia/Bangkok')",
            stdout=output, stderr=subprocess.STDOUT)
    backup = ROOT / "backups" / (version + ".dump")
    with backup.open("xb") as output:
        run(*COMPOSE, "exec", "-T", "pay59-db", "pg_dump", "-U", "postgres",
            "-Fc", "-d", "lunamu_pay59", stdout=output)
    with log.open("ab") as output:
        run(*COMPOSE, "run", "--rm", "--no-deps", "-T", "web", "python", "-m", "alembic",
            "-c", "backend/alembic.ini", "upgrade", "head", stdout=output, stderr=subprocess.STDOUT)
        # Exercise the exact production factory and schema while the existing worker still serves traffic.
        run(*COMPOSE, "run", "--rm", "--no-deps", "-T", "web", "python", "-c",
            "from backend.app.main import create_app; create_app()",
            stdout=output, stderr=subprocess.STDOUT)
    try:
        run(*UP, "web")
        check_app()
        link = ROOT / ("current-" + version)
        link.symlink_to(release)
        link.replace(current)
    except Exception:
        if previous:
            print("Restoring previous application image", flush=True)
            run(*UP, "web", cwd=previous)
        raise
    print("Pay59 application healthy:", version, flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    with (SHARED / "publish.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if sys.argv[1] == "--check":
            verify_settings()
            check_app()
            print("Runtime:", runtime_image(), "Pay59:", (ROOT / "current").resolve(strict=True).name)
        else:
            publish(sys.argv[1])
