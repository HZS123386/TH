"""Package the staged ZX application for its dedicated service."""

import argparse
import tarfile
from pathlib import Path


def package(staging: Path, destination: Path) -> None:
    root = Path(__file__).resolve().parents[1]
    app = staging / "TH"
    dist = root / "dist"
    site = app / "backend/lunamu_web"
    required = [dist / "index.html", site / "index.html", app / "backend/app/lunamu_report.py", app / "backend/app/lunamu_product.py", app / "h5_admin/lunamu_admin.py",
                app / "h5_admin/web/monitor.js", app / "h5_admin/web/monitor.css", app / "h5_admin/pay59_monitor.py",
                app / "backend/migrations/versions/20261218_pay59_monitor.py",
                app / "backend/migrations/versions/20261218_pay59_metrics.py", app / "h5_admin/pay59_media.py",
                dist / "studio/index.html", app / "h5_admin/lunamu_studio.py",
                app / "backend/app/lunamu-line.mjs", app / "backend/migrations/versions/20261202_lunamu_click.py",
                app / "backend/migrations/versions/20261216_lunamu_pay_click.py",
                app / "backend/migrations/versions/20261217_lunamu_event_report.py",
                app / "backend/migrations/versions/20261217_studio_threads.py", app / "h5_admin/lunamu_conversations.py"]
    for source in required:
        if not source.is_file():
            raise SystemExit(f"Missing {source}. Run the ZX build and staging steps first.")
    if (site / "index.html").read_bytes() != (dist / "index.html").read_bytes():
        raise SystemExit("Re-run prepare-zx.py for the current frontend build.")
    entries = {}
    for folder in ("backend/app", "backend/migrations", "backend/vendor", "backend/content", "h5_admin", "src/lib"):
        for source in (app / folder).rglob("*"):
            relative = source.relative_to(app)
            if (source.is_file() and not source.is_symlink() and "__pycache__" not in relative.parts
                    and all(not part.startswith(".") for part in relative.parts) and source.suffix != ".pyc"):
                entries["TH/" + relative.as_posix()] = source
    for name in ("backend/__init__.py", "backend/requirements.txt", "backend/alembic.ini", "package.json",
                 "scripts/thai-engine.mjs", "scripts/thai-fortune.mjs", "scripts/birth-locations.mjs"):
        entries["TH/" + name] = app / name
    for source in dist.rglob("*"):
        if source.is_file():
            relative = source.relative_to(dist)
            name = "TH/backend/lunamu_web/" + relative.as_posix()
            entries[name] = source
            compressed = (site / relative).with_name(source.name + ".gz")
            if compressed.is_file():
                entries[name + ".gz"] = compressed
    for name in ("Dockerfile", "compose.yaml", "Caddyfile"):
        entries[name] = root / "deploy/pay59" / name
    with tarfile.open(destination, "x:gz") as archive:
        for name, source in sorted(entries.items()):
            archive.add(source, arcname=name, recursive=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("staging", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    package(args.staging.resolve(), args.destination.resolve())
