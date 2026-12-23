"""Install the built ZX landing page in a staging checkout of the shared main release."""
import argparse
import gzip
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = "4d8d5b4e83797169680e652c01285f2c80f36f45"
ADMIN_BASE = "01c3d90797cc3f200415b804d9a181a929ada82e"
SERVICE_PATCHES = tuple(str(ROOT / "integration" / name) for name in (
    "main-api.patch", "shared-admin-api.patch", "visit-visibility.patch", "zx-line-friends.patch",
    "lunamu-payment.patch", "pay59-service.patch"))


def git(stage, *args, check=True):
    return subprocess.run(["git", "-C", str(stage), *args], check=check, capture_output=True)


def matches_release(stage, filename):
    # Later patches overlap earlier hunks. On a repeat build check against the
    # full patch series without reversing any changes in the working checkout.
    base = git(stage, "show", f"{BASE}:{filename}", check=False)
    if base.returncode or not (stage / filename).is_file():
        return False
    with tempfile.TemporaryDirectory() as tmp:
        expected = Path(tmp) / filename
        expected.parent.mkdir(parents=True, exist_ok=True)
        expected.write_bytes(base.stdout)
        for patch in SERVICE_PATCHES:
            git(tmp, "apply", "--no-index", "--ignore-space-change", "--include=" + filename, patch)
        return expected.read_bytes().replace(b"\r\n", b"\n") == (stage / filename).read_bytes().replace(b"\r\n", b"\n")


def apply_patch(stage, patch):
    # The shared base includes LF, CRLF and mixed files. Match their source context on either OS.
    apply = ("apply", "--ignore-space-change")
    stats = git(stage, "apply", "--numstat", "-z", patch).stdout.decode().split("\0")
    pending = []
    for item in filter(None, stats):
        filename = item.split("\t", 2)[2]
        include = "--include=" + filename
        check = git(stage, *apply, include, "--check", patch, check=False)
        if check.returncode == 0:
            pending.append(include)
        elif git(stage, *apply, include, "--reverse", "--check", patch, check=False).returncode:
            if not matches_release(stage, filename):
                sys.exit(check.stderr.decode(errors="replace"))
    if pending:
        git(stage, *apply, *pending, patch)


def install_admin_web(stage):
    # Build the standalone menu from the same FATE workspace used by the shared admin.
    web = Path("TH/h5_admin/web")
    with tempfile.TemporaryDirectory() as directory:
        source = Path(directory) / web
        source.mkdir(parents=True)
        for name in ("index.html", "admin.css", "admin.js"):
            asset = git(stage, "show", f"{ADMIN_BASE}:{web.as_posix()}/{name}")
            (source / name).write_bytes(asset.stdout)
        for name in ("zx-admin-delivery.patch", "fatehoro-admin.patch", "pay59-web.patch"):
            git(directory, "apply", "--no-index", "--ignore-space-change",
                "--include=TH/h5_admin/web/*", str(ROOT / "integration" / name))
        shutil.copytree(source, stage / web, dirs_exist_ok=True)
        for name in ("monitor.js", "monitor.css"):
            shutil.copyfile(ROOT / "dist-server" / name, stage / web / name)


def install(stage):
    build = ROOT / "dist"
    renderer = ROOT / "dist-server/lunamu-line.mjs"
    if not all(path.is_file() for path in (build / "index.html", build / "report-export.js", renderer,
                                           build / "report-fonts/NotoSansSC-Bold.ttf", build / "report-fonts/NotoSansThai-Bold.ttf")):
        sys.exit("Build ZX with pnpm build first.")
    if not (stage / "TH/backend/app/life_reports.py").is_file():
        sys.exit("Expected a staging checkout of main containing the shared report service.")
    head = git(stage, "rev-parse", "HEAD").stdout.decode().strip()
    if head != BASE:
        sys.exit(f"Expected main {BASE}, found {head}. Reconcile the release patch before upgrading the base.")
    for patch in SERVICE_PATCHES:
        apply_patch(stage, patch)
    install_admin_web(stage)
    backend = stage / "TH/backend"
    shutil.copyfile(ROOT / "integration/lunamu_admin.py", stage / "TH/h5_admin/lunamu_admin.py")
    shutil.copyfile(ROOT / "integration/lunamu_line_stats.py", stage / "TH/h5_admin/lunamu_line_stats.py")
    for name in ("pay59_monitor.py","pay59_media.py"):
        shutil.copyfile(ROOT / "integration" / name, stage / "TH/h5_admin" / name)
    shutil.copyfile(ROOT / "integration/lunamu_studio.py", stage / "TH/h5_admin/lunamu_studio.py")
    shutil.copyfile(ROOT / "integration/lunamu_conversations.py", stage / "TH/h5_admin/lunamu_conversations.py")
    shutil.copyfile(ROOT / "src/activity.json", backend / "app/lunamu_activity.json")
    shutil.copyfile(ROOT / "integration/lunamu.py", backend / "app/lunamu.py")
    shutil.copyfile(ROOT / "integration/lunamu_voice.py", backend / "app/lunamu_voice.py")
    for filename in ("lunamu_report.py", "lunamu_book.py", "lunamu_book_labels.json", "lunamu_handoff.py", "lunamu_product.py"):
        shutil.copyfile(ROOT / "integration" / filename, backend / "app" / filename)
    shutil.copyfile(renderer, backend / "app/lunamu-line.mjs")
    for migration in ("20261202_lunamu_click.py", "20261216_lunamu_pay_click.py", "20261217_lunamu_event_report.py",
                      "20261217_studio_threads.py", "20261218_pay59_monitor.py", "20261218_pay59_metrics.py"):
        shutil.copyfile(ROOT / "integration" / migration, backend / "migrations/versions" / migration)
    if (backend / "tests").is_dir():
        for filename in ("test_lunamu.py", "test_lunamu_admin.py", "test_lunamu_line_stats.py", "test_lunamu_payment.py", "test_lunamu_studio.py", "test_pay59_monitor.py","test_pay59_metrics.py"):
            shutil.copyfile(ROOT / "integration" / filename, backend / "tests" / filename)
    # Publish the HTML last so a repeat build can finish while the previous entry still works.
    site = backend / "lunamu_web"
    site.mkdir(exist_ok=True)
    for source in build.iterdir():
        if source.is_dir():
            shutil.copytree(source, site / source.name, dirs_exist_ok=True)
        elif source.name != "index.html":
            shutil.copy2(source, site / source.name)
    for source in build.rglob("*"):
        if source.suffix in {".js", ".css", ".html", ".svg", ".json", ".ttf"}:
            compressed = site / (source.relative_to(build).as_posix() + ".gz")
            if source.stat().st_size >= 1024 or compressed.exists() or source.name == "report-export.js":
                compressed.write_bytes(gzip.compress(source.read_bytes(), mtime=0))
    entry = site / "index.html.next"
    shutil.copyfile(build / "index.html", entry)
    entry.replace(site / "index.html")
    print("ZX is staged at /zx/ in", stage)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("staging", type=Path, help="main staging checkout, or a new directory with --from-main")
    parser.add_argument("--from-main", type=Path, help="clone the pinned sources from an existing main repository")
    args = parser.parse_args()
    target = args.staging.resolve()
    if args.from_main and not target.exists():
        subprocess.run(["git", "clone", "--no-checkout", "--single-branch", "--branch", "main",
                        str(args.from_main.resolve()), str(target)], check=True)
        git(target, "checkout", "--detach", BASE)
    install(target)
