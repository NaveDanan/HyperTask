#!/usr/bin/env bash
# Prepare a private Linux runtime from the pinned upstream tree and its frozen wheel set.
set -euo pipefail
umask 077
if [[ $# != 2 || $2 != /* ]]; then
    echo "Usage: bash HyperHermesPrepare.sh <hermes-agent checkout> <new absolute bundle directory>" >&2
    exit 2
fi
commit=a6a705983d77be85fa50121eb5f7768f4f6c321d
[[ "$(git -C "$1" rev-parse HEAD)" == "$commit" ]] || { echo 'Expected Hermes v1.0.8' >&2; exit 1; }
bundle=$2
mkdir -- "$bundle"
mkdir "$bundle/runtime"
cp "$(command -v bwrap)" "$bundle/bwrap"
cp "$(dirname "$0")/HyperHermesAgent.py" "$bundle/agent.py"
git -C "$1" archive "$commit" | tar -xf - -C "$bundle/runtime" --one-top-level=src
cd "$bundle/runtime"
uv --no-config --no-cache python install --no-bin --install-dir "$PWD/install" 3.14.7
mv install/cpython-3.14.7-linux-x86_64-gnu python
uv --no-config --no-cache export --directory src --frozen --no-dev --no-emit-project --no-editable \
    --output-file "$PWD/requirements.txt" >/dev/null
uv --no-config --no-cache pip install --python "$PWD/python/bin/python3.14" --target "$PWD/packages" \
    --link-mode copy --only-binary :all: --require-hashes --index-url https://pypi.org/simple -r requirements.txt
printf '%s\n' "$commit" > "$bundle/commit"
