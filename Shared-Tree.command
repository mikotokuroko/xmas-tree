#!/bin/zsh
# Double-click from Finder to run the shared tree on this Mac only.
set -eu
cd -P -- "$0:h"
for runtime in "$HOME/.local/share/fnm/aliases/default/bin/node" /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node || true)"; do
  if [[ -x "$runtime" ]] && "$runtime" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
    exec "$runtime" server/launch.mjs "$@"
  fi
done
print -u2 "This preview needs Node.js 24 or later. Christmas-Tree.html also works on its own."
exit 1
