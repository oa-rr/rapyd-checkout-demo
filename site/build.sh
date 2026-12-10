#!/usr/bin/env bash
# Copies the store into site/public with the API at /api (same origin, behind the login).
set -euo pipefail
cd "$(dirname "$0")"
rm -rf public && mkdir public
cp -r ../index.html ../logos public/
sed -i 's#<meta name="api-base" content="[^"]*">#<meta name="api-base" content="/api">#' public/index.html
grep -q '<meta name="api-base" content="/api">' public/index.html
