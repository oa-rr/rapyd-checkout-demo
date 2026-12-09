#!/usr/bin/env bash
# Renders each SVG here to a PNG at 2x with headless Chromium (CHROME=path to override).
set -euo pipefail
cd "$(dirname "$0")"
CHROME=${CHROME:-$(ls -d ~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome 2>/dev/null | tail -1)}
for svg in *.svg; do
  read -r w h < <(python3 -c "import re,sys;s=open(sys.argv[1]).read(500);print(*re.search(r'width=\"(\d+)\" height=\"(\d+)\"',s).groups())" "$svg")
  "$CHROME" --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=1 --window-size="$w,$h" --screenshot="$PWD/${svg%.svg}.png" "file://$PWD/$svg" 2>/dev/null
done
