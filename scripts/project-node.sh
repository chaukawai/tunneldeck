#!/bin/bash
# Prefer the latest installed Node 24 for releases. Finder can inherit a PATH
# where Homebrew shadows NVM, even after a successful "nvm use".
project_node_candidates() {
  local versions="${NVM_DIR:-$HOME/.nvm}/versions/node"
  printf '%s\n' "$versions"/v24.*/bin/node | /usr/bin/sort -Vr
  printf '%s\n' /opt/homebrew/opt/node@24/bin/node /usr/local/opt/node@24/bin/node
  command -v node || true
  printf '%s\n' "$versions"/v*/bin/node /opt/homebrew/opt/node@*/bin/node /usr/local/opt/node@*/bin/node | /usr/bin/sort -Vr
}

use_project_node() {
  local binary bin version manifest
  manifest="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/package.json"
  export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
  while IFS= read -r binary; do
    bin="${binary%/*}"
    [ -x "$binary" ] && [ -x "$bin/npm" ] || continue
    # npm bundles semver, so this works even before the first npm install.
    version="$("$binary" --input-type=module -e '
      import { createRequire } from "node:module";
      import { realpathSync } from "node:fs";
      if (!import.meta.main) process.exit(1);
      const fromNpm = createRequire(realpathSync(process.argv[1]));
      const range = fromNpm(process.argv[2]).engines.node;
      if (!fromNpm("semver").satisfies(process.version, range)) process.exit(1);
      console.log(process.version);
    ' "$bin/npm" "$manifest" 2>/dev/null)" || continue
    [ -n "$version" ] || continue
    export PATH="$bin:$PATH" NODE_BINARY="$binary" npm_execpath="$bin/npm"
    return 0
  done < <(project_node_candidates)
  echo "搵唔到符合 package.json 要求嘅 Node.js 同 npm。請安裝 Node.js 24.15 或更新嘅 24.x 版本。" >&2
  return 1
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  use_project_node
  exec "$NODE_BINARY" "$@"
fi
