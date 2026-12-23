"""Build the paid ZX site locally and publish it with the existing FATE SSH key."""

import argparse
import hashlib
import os
import secrets
import shlex
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
REMOTE = "/opt/fateluma-zx-pay"
HOST = "fatenatal-prod"
SSH = ["ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
       "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", HOST]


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


def activate(release):
    script = ROOT / "deploy/fateluma/release.py"
    subprocess.run([*SSH, f"sudo -n python3 - {release}"],
                   input=script.read_text(encoding="utf-8").encode("utf-8"), check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    main = ROOT.parent.parent if (ROOT.parent.parent / "TH").is_dir() else ROOT.parent / "FATE"
    parser.add_argument("--from-main", type=Path, default=main)
    args = parser.parse_args()
    release = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(3)
    print(f"Publishing fateluma.top via {HOST}, release {release}", flush=True)
    subprocess.run([*SSH, f"sudo -n test -s {REMOTE}/shared/runtime.env"], check=True)
    pnpm = "pnpm.cmd" if os.name == "nt" else "pnpm"
    subprocess.run([pnpm, "build"], cwd=ROOT, env={**os.environ, "FATELUMA_PUBLIC_BUILD": "1"}, check=True)
    with tempfile.TemporaryDirectory(prefix="fatescope-") as tmp:
        stage = Path(tmp) / "stage"
        bundle = Path(tmp) / "release.tar.gz"
        python = [sys.executable, "-X", "utf8"]
        subprocess.run([*python, ROOT / "scripts/prepare-zx.py", stage, "--from-main", args.from_main],
                       check=True)
        subprocess.run([*python, ROOT / "scripts/package-fateluma.py", stage, bundle], check=True)
        upload(bundle, release)
    activate(release)


if __name__ == "__main__":
    main()
