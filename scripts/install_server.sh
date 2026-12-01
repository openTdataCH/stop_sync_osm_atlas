#!/bin/sh
# Install or update this checkout on a server without Docker. Documented in
# documentation/3. Application architecture & deployment.md, section "Deployment without Docker".
#
# Run it after every `git checkout`, as the user the services run as, with DATABASE_URI set. It
#   1. checks out the engine at the commit pinned in engine.ref into engine/,
#   2. installs the application and that engine into one virtualenv, .venv/ (VENV to change it), and checks that
#      WeasyPrint finds its system libraries,
#   3. waits for the database and applies the migrations.
# Running it again changes nothing that is already in place. PYTHON names the interpreter that creates the
# virtualenv (default python3; 3.11 or newer, CI tests 3.13).
set -eu

cd "$(dirname "$0")/.."
venv=${VENV:-.venv}
pin=$(cat engine.ref)
engine_repository=https://github.com/openTdataCH/osm-public-transport-matcher.git

if [ -z "${DATABASE_URI:-}" ]; then
    echo "DATABASE_URI is not set: run this with the environment of the services" >&2
    exit 2
fi

# 1. The engine at the pinned commit, inside the checkout: the scheduler runs its command, and the
#    documentation portal shows its pages, its version and links to its source.
if [ ! -e engine/.git ]; then
    rmdir engine 2>/dev/null || true
    git clone --quiet "$engine_repository" engine
fi
if ! git -C engine cat-file -e "$pin^{commit}" 2>/dev/null; then
    git -C engine fetch --quiet origin
fi
git -C engine checkout --quiet --detach "$pin"

# 1b. Compiled frontend JavaScript bundles (Strategy B: release tarball for tagged checkouts,
#     or local build if Node/npm is available).
app_tag=$(git describe --tags --exact-match --match 'v*' 2>/dev/null || true)
if [ -n "$app_tag" ] && command -v curl >/dev/null 2>&1; then
    bundle_url="https://github.com/openTdataCH/stop_sync_osm_atlas/releases/download/${app_tag}/frontend-${app_tag}.tar.gz"
    stage_dir=$(mktemp -d)
    if curl -fsSL "$bundle_url" | tar -xz -C "$stage_dir"; then
        rm -rf static/js.prev
        [ -d static/js ] && mv static/js static/js.prev
        mv "$stage_dir" static/js
        rm -rf static/js.prev
    else
        rm -rf "$stage_dir"
        echo "Warning: could not download $bundle_url; falling back to local build if npm is installed." >&2
    fi
fi
if [ ! -f static/js/base.js ]; then
    if command -v npm >/dev/null 2>&1; then
        npm ci --silent
        NODE_ENV=production npm run build:ts
    else
        echo "Missing compiled static/js/ bundles. Check out a tagged release with published assets or install Node 22 and run 'npm ci && npm run build:ts'." >&2
        exit 2
    fi
fi

# 2. One virtualenv for the website, the scheduler and the engine command. pip reinstalls a local folder every time,
#    so the installed engine matches the checkout although its version number does not change with every commit.
if [ ! -x "$venv/bin/python" ]; then
    "${PYTHON:-python3}" -m venv "$venv"
fi
"$venv/bin/python" -c 'import sys; sys.exit(sys.version_info < (3, 11))' || {
    echo "$venv uses Python $("$venv/bin/python" -V); 3.11 or newer is needed: remove $venv and set PYTHON" >&2
    exit 2
}
# Without the venv module's pip (Debian and Ubuntu package it as python3-venv), the virtualenv is left half made.
"$venv/bin/python" -m pip --version > /dev/null 2>&1 || {
    echo "$venv has no pip: install python3-venv (Debian, Ubuntu), then remove $venv and run this again" >&2
    exit 2
}
"$venv/bin/python" -m pip install --quiet --disable-pip-version-check -r requirements.txt './engine[swiss,acquisition]'
"$venv/bin/osm-public-transport-matcher" --help > /dev/null
"$venv/bin/python" -c 'import weasyprint' || {
    echo "WeasyPrint cannot load its system libraries; install libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0" >&2
    exit 2
}

# 3. The database schema.
export PYTHONPATH="$PWD${PYTHONPATH:+:$PYTHONPATH}"
"$venv/bin/python" backend/importing/init.py
FLASK_APP=backend/app.py "$venv/bin/flask" db upgrade

echo "Installed $(git describe --tags --match 'v*' --always) with engine $(git -C engine describe --tags --match 'v*' --always)."
echo "Restart the web and scheduler services."
