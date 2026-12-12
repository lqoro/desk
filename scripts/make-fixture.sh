#!/bin/sh
# Build a throwaway browser test copy of the desk (fictional data, fake Google) into the folder you name.
set -eu
cd "$(dirname "$0")/.."
out="${1:?usage: make-fixture.sh <empty-folder>}"
mkdir -p "$out"
cp docs/*.js docs/*.css docs/*.wasm docs/*.woff2 docs/package.json "$out"/
cp tools/fixture.js "$out"/fixture.js
sed -e 's|<html lang="en">|<html lang="en" data-fixture>|' -e 's|<script src="./app.js" type="module"></script>|<script src="./fixture.js" type="module"></script>|' docs/index.html > "$out/index.html"
echo "fixture ready in $out"
