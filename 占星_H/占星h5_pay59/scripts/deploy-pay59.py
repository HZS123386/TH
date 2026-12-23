"""Build the paid ZX site locally and publish it with the existing FATE SSH key."""

import argparse
import hashlib
import json
import os
import secrets
import shlex
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[1]
REMOTE = "/opt/lunamu-zx-pay59"
HOST = "fatenatal-prod"
SSH = ["ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
       "-o", "ConnectTimeout=15", "-o", "ConnectionAttempts=3",
       "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4", HOST]


def upload(archive, release):
    with archive.open("rb") as data:
        digest = hashlib.sha256(data.read()).hexdigest()
        data.seek(0)
        # Store the archive outside the build context. An interrupted upload is never activated.
        receive = f"""set -eu
cd {REMOTE}/releases
mkdir -m 700 {release}
cd {release}
trap 'rm -f .upload' EXIT
cat > .upload
echo '{digest}  .upload' | sha256sum -c -
tar --no-same-owner -xzf .upload
"""
        subprocess.run([*SSH, "sudo -n bash -c " + shlex.quote(receive)], stdin=data, check=True)


def run_remote(release):
    script = ROOT / "deploy/pay59/release.py"
    subprocess.run([*SSH, f"sudo -n python3 - {release}"],
                   input=script.read_text(encoding="utf-8").encode("utf-8"), check=True)


def check_public(expected_index=None):
    origin = "https://fateastro.top"
    for path in ("/health", "/zx/", "/", "/studio/", "/api/landing/config",
                 "/admin/", "/admin/monitor.js", "/admin/monitor.css"):
        with urlopen(origin + path, timeout=15) as response:
            content = response.read()
            if response.url != origin + path or response.status != 200 or not content:
                raise RuntimeError(f"Unexpected response for {origin}{path}")
            if path == "/health" and json.loads(content).get("status") != "ok":
                raise RuntimeError("Pay59 health check failed")
            if path == "/admin/" and b"/admin/admin.js" not in content:
                raise RuntimeError("Pay59 administrator page is unavailable")
            if path.startswith("/admin/monitor.") and expected_index:
                if content != (ROOT / "dist-server" / path.rsplit("/", 1)[1]).read_bytes():
                    raise RuntimeError(f"Unexpected Pay59 dashboard build at {path}")
            if path in ("/zx/", "/"):
                if b"LUNAMU" not in content or (expected_index and content != expected_index):
                    raise RuntimeError(f"{origin}{path} does not serve the expected Pay59 build")
        print("HTTPS OK", origin + path, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    main = ROOT.parent.parent if (ROOT.parent.parent / "TH").is_dir() else ROOT.parent / "FATE"
    parser.add_argument("--from-main", type=Path, default=main)
    parser.add_argument("--check", action="store_true", help="Check SSH, the running application and public HTTPS without deploying")
    args = parser.parse_args()
    if args.check:
        run_remote("--check")
        check_public()
        return
    release = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(3)
    print(f"Publishing Pay59 via {HOST}, release {release}", flush=True)
    subprocess.run([*SSH, f"sudo -n test -s {REMOTE}/shared/runtime.env"], check=True)
    pnpm = "pnpm.cmd" if os.name == "nt" else "pnpm"
    subprocess.run([pnpm, "build"], cwd=ROOT, check=True)
    expected_index = (ROOT / "dist/index.html").read_bytes()
    with tempfile.TemporaryDirectory(prefix="pay59-") as tmp:
        stage = Path(tmp) / "stage"
        bundle = Path(tmp) / "release.tar.gz"
        python = [sys.executable, "-X", "utf8"]
        subprocess.run([*python, ROOT / "scripts/prepare-zx.py", stage, "--from-main", args.from_main],
                       check=True)
        subprocess.run([*python, ROOT / "scripts/package-pay59.py", stage, bundle], check=True)
        upload(bundle, release)
    run_remote(release)
    check_public(expected_index)


if __name__ == "__main__":
    main()
