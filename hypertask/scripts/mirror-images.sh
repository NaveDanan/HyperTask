#!/usr/bin/env bash
set -euo pipefail
# Mirror the upstream infrastructure pins and, with --hypercloud-tag, the unified image.
cd -- "$(dirname -- "$0")/.."
exec python3 scripts/mirror-images.py "$@"
