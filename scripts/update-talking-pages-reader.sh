#!/bin/sh
# Puts the Talking Pages reader of a release (or a branch) in cps/static/talking-pages.
#   scripts/update-talking-pages-reader.sh v0.2.0
# Needs git, Python, and EduGame Kit (pip install git+https://github.com/togetherings/edugame-kit.git).
set -e
ref="${1:?Say which Talking Pages release, like v0.2.0}"
here="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git clone --quiet --depth 1 --branch "$ref" https://github.com/togetherings/talking-pages "$work/talking-pages"
keep="$work/keep"
mkdir "$keep"
cp "$here/cps/static/talking-pages/README.md" "$keep/" 2>/dev/null || true
python "$work/talking-pages/tools/reader_only.py" "$here/cps/static/talking-pages"
cp "$work/talking-pages/LICENSE" "$here/cps/static/talking-pages/LICENSE"
cp "$keep/README.md" "$here/cps/static/talking-pages/" 2>/dev/null || true
echo "Now change the version in cps/static/talking-pages/README.md and requirements.txt to $ref."
