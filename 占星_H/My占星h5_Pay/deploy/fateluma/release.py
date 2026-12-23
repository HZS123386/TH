"""Run over SSH on the FATE host. Only this project's Compose stack is updated."""

import fcntl
import ipaddress
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit


ROOT = Path("/opt/fateluma-zx-pay")
SHARED = ROOT / "shared"
GATEWAY = "astro-life-gateway"
COMPOSE = ["docker", "compose", "-p", "fateluma-zx-pay"]
UP = [*COMPOSE, "up", "-d", "--no-build", "--wait", "--wait-timeout", "100"]


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def inspect(container, field):
    return subprocess.check_output(["docker", "inspect", "-f", field, container], text=True).strip()


def publish(version):
    if not re.fullmatch(r"[0-9]{8}-[0-9]{6}-[0-9a-f]{6}", version):
        raise ValueError("Invalid release name")
    release = ROOT / "releases" / version
    current = ROOT / "current"
    previous = current.resolve() if current.is_symlink() else None
    os.chdir(release)
    config = (SHARED / "runtime.env").read_text().splitlines()
    databases = [urlsplit(s.partition("=")[2]) for s in config if s.startswith("DATABASE_URL=")]
    if len(databases) != 1 or (databases[0].hostname, databases[0].path) != ("fatescope-db", "/fatescope"):
        raise RuntimeError("Refusing migration outside the dedicated project database")
    gateway = ipaddress.ip_address(inspect(GATEWAY, "{{.NetworkSettings.Networks.ipplay_default.IPAddress}}"))
    runtime = inspect("astro-life-report", "{{.Config.Image}}")
    Path(".env").write_text(f"FATELUMA_RELEASE={version}\nFATELUMA_GATEWAY_IP={gateway}\n")
    run(*COMPOSE, "config", "--quiet")
    log = ROOT / "backups" / (version + ".log")
    print("Building image, server log:", log, flush=True)
    with log.open("ab") as output:
        run("docker", "build", "--build-arg", f"RUNTIME_IMAGE={runtime}",
            "-t", f"fateluma-zx-pay:{version}", ".", stdout=output, stderr=subprocess.STDOUT)
    run(*UP, "fatescope-db")
    backup = ROOT / "backups" / (version + ".dump")
    with backup.open("xb") as output:
        run(*COMPOSE, "exec", "-T", "fatescope-db", "pg_dump", "-U", "postgres",
            "-Fc", "-d", "fatescope", stdout=output)
    with log.open("ab") as output:
        run(*COMPOSE, "run", "--rm", "--no-deps", "-T", "web", "python", "-m", "alembic",
            "-c", "backend/alembic.ini", "upgrade", "head", stdout=output, stderr=subprocess.STDOUT)
    try:
        run(*UP, "web")
        for path in ("/health", "/zx/index.html", "/studio/", "/api/landing/config"):
            run("docker", "exec", GATEWAY, "wget", "-q", "-T", "8", "-O", "/dev/null",
                "http://fateluma-zx-pay:8000" + path)
        link = ROOT / ("current-" + version)
        link.symlink_to(release)
        link.replace(current)
    except Exception:
        if previous:
            print("Restoring previous application image", flush=True)
            run(*UP, "web", cwd=previous)
        raise
    print("FateLuma paid application healthy:", version, flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    with (SHARED / "publish.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        publish(sys.argv[1])
