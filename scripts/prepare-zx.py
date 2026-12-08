"""Install the built ZX landing page in a staging checkout of the shared main release."""
import argparse
import gzip
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = "4d8d5b4e83797169680e652c01285f2c80f36f45"


def git(stage, *args, check=True):
    return subprocess.run(["git", "-C", str(stage), *args], check=check, capture_output=True)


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
    patch = str(ROOT / "integration/main-api.patch")
    # The shared base includes LF, CRLF and mixed files. Match their source context on either OS.
    apply = ("apply", "--ignore-space-change")
    stats = git(stage, "apply", "--numstat", "-z", patch).stdout.decode().split("\0")
    pending = []
    for item in filter(None, stats):
        include = "--include=" + item.split("\t", 2)[2]
        check = git(stage, *apply, include, "--check", patch, check=False)
        if check.returncode == 0:
            pending.append(include)
        elif git(stage, *apply, include, "--reverse", "--check", patch, check=False).returncode:
            sys.exit(check.stderr.decode(errors="replace"))
    if pending:
        git(stage, *apply, *pending, patch)
    backend = stage / "TH/backend"
    shutil.copyfile(ROOT / "integration/lunamu.py", backend / "app/lunamu.py")
    shutil.copyfile(ROOT / "integration/lunamu_voice.py", backend / "app/lunamu_voice.py")
    for filename in ("lunamu_report.py", "lunamu_book.py", "lunamu_book_labels.json"):
        shutil.copyfile(ROOT / "integration" / filename, backend / "app" / filename)
    shutil.copyfile(renderer, backend / "app/lunamu-line.mjs")
    migration = "20261202_lunamu_click.py"
    shutil.copyfile(ROOT / "integration" / migration, backend / "migrations/versions" / migration)
    if (backend / "tests").is_dir():
        shutil.copyfile(ROOT / "integration/test_lunamu.py", backend / "tests/test_lunamu.py")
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
