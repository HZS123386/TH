"""Add private audit storage to a staged copy of the T59 Compose project."""
import os
from pathlib import Path
import re
import stat
import sys


APP_UID = 10001
AUDIT_DIRS = ("sunlands-http", ".sunlands-keys")
LOCATION = "      - /opt/astro-life-report/shared/data/birth-locations.sqlite3:/app/TH/data/birth-locations.sqlite3:ro\n"


def audit_compose(source: str) -> str:
    # The application service name changes each release. Keep the database and all existing mounts intact.
    apps = list(re.finditer(r"(?m)^  (fatecard-app(?:-v\d+)?|app):\n((?:    .*\n|\n)+)", source))
    if not source.startswith("name: fatecard\n") or len(apps) != 1:
        raise ValueError("Expected one T59 application service")
    app = apps[0].group(2)
    if ("    image: fatecard-app:" not in app or "    read_only: true\n" not in app
            or "/opt/fatecard/shared/runtime.env" not in app or app.count(LOCATION) != 1):
        raise ValueError("Unexpected T59 application configuration")
    mounts = "".join(
        f"      - type: bind\n        source: /opt/fatecard/shared/{name}\n"
        f"        target: /app/TH/data/{name}\n        bind:\n          create_host_path: false\n"
        for name in AUDIT_DIRS
    )
    if any(name in source for name in AUDIT_DIRS):
        if LOCATION + mounts not in app or any(source.count(name) != 2 for name in AUDIT_DIRS):
            raise ValueError("Conflicting T59 audit mounts")
        return source
    end = apps[0].start(2) + app.index(LOCATION) + len(LOCATION)
    return source[:end] + mounts + source[end:]


def stage(release: Path):
    release = release.absolute()
    root = release.parent.parent
    shared = root / "shared"
    compose = release / "compose.yaml"
    if (root != Path("/opt/fatecard") or release.parent.name != "releases"
            or release.resolve(strict=True) != release or (root / "current").resolve() == release
            or shared.resolve(strict=True) != shared or compose.is_symlink() or compose.stat().st_nlink != 1):
        raise ValueError("Expected an inactive T59 release")
    original = compose.read_text(encoding="utf-8")
    updated = audit_compose(original)
    for name in AUDIT_DIRS:
        path = shared / name
        if not path.exists():
            path.mkdir(mode=0o700)
            os.chown(path, APP_UID, APP_UID)
        info = path.lstat()
        if (not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o700
                or (info.st_uid, info.st_gid) != (APP_UID, APP_UID)):
            raise ValueError(f"Unsafe permissions on {name}")
    if updated != original:
        temp = release / "compose.audit.tmp"
        with temp.open("x", encoding="utf-8", newline="\n") as f:
            os.fchmod(f.fileno(), stat.S_IMODE(compose.stat().st_mode))
            f.write(updated)
        os.replace(temp, compose)


if __name__ == "__main__":
    stage(Path(sys.argv[1]))
