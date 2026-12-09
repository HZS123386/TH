#!/usr/bin/env bash
set -euo pipefail

release=${1:?release version required}
[[ "$release" =~ ^[0-9]{8}-[0-9]{6}$ ]] || exit 2
upload="/home/ubuntu/astro-upload/$release"
root=/opt/astro-life-report
destination="$root/releases/$release"
runtime="$root/shared/runtime.env"
uploaded_runtime="$upload/runtime.env"

if [[ -e "$runtime" || -L "$runtime" ]]; then
    if [[ ! -f "$runtime" || ! -s "$runtime" ]]; then
        echo 'Existing runtime settings are invalid; leave them unchanged.' >&2
        exit 3
    fi
    if [[ -e "$uploaded_runtime" || -L "$uploaded_runtime" ]]; then
        cmp --silent "$uploaded_runtime" "$runtime" || {
            echo 'Existing runtime settings differ; leave them unchanged.' >&2
            exit 3
        }
    fi
elif [[ ! -f "$uploaded_runtime" || ! -s "$uploaded_runtime" ]]; then
    echo 'First install requires a private runtime.env.' >&2
    exit 3
fi

install -d -m 750 "$root" "$root/releases" "$root/shared" "$destination"
install -d -o 10001 -g 10001 -m 750 "$root/shared/data"
tar -xzf "$upload/application.tar.gz" -C "$destination"
python3 - "$upload/manifest.json" "$destination" <<'PY'
import hashlib,json,sys
from pathlib import Path
manifest=json.load(open(sys.argv[1]))
root=Path(sys.argv[2]).resolve()
for item in manifest['manifest']:
    target=(root/item['path']).resolve()
    if root not in target.parents:
        raise RuntimeError('Invalid manifest path')
    if hashlib.sha256(target.read_bytes()).hexdigest()!=item['sha256']:
        raise RuntimeError('Release file verification failed')
print('RELEASE_FILES_VERIFIED',len(manifest['manifest']))
PY

if [[ ! -e "$runtime" && ! -L "$runtime" ]]; then
    private_runtime=$(mktemp "$root/shared/.runtime.env.XXXXXXXX")
    trap 'rm -f -- "$private_runtime"' EXIT
    install -o root -g root -m 600 "$uploaded_runtime" "$private_runtime"
    # Publish the first copy atomically without replacing a file created in the meantime.
    ln -T -- "$private_runtime" "$runtime"
fi
install -m 644 "$upload/manifest.json" "$destination/manifest.json"
printf 'ASTRO_RELEASE=%s\n' "$release" > "$destination/.env"
chmod 600 "$destination/.env"
cd "$destination"
docker compose config --quiet
docker compose build app
printf 'IMAGE_BUILT %s\n' "$release"
