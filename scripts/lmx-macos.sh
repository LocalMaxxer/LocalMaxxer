#!/bin/sh
# LocalMaxxer lmx launcher
self="$0"
while [ -L "$self" ]; do
  to="$(readlink "$self")"
  case "$to" in /*) self="$to" ;; *) self="$(dirname "$self")/$to" ;; esac
done
contents="$(cd "$(dirname "$self")/../.." && pwd -P)"
export ELECTRON_RUN_AS_NODE=1
exec "$contents/MacOS/LocalMaxxer" "$contents/Resources/app/dist/main/cli.js" "$@"
