#!/usr/bin/env bash
# Builds the TinyASR helper (Apple Silicon): engine/tinyasr/build.sh <output file>
# libtinyasr.a, tinyasr.h and LICENSE come from https://github.com/dkaraush/tinyasr at 82df8aaa266baacd80f54f80459028dd24e55b31:
#   cargo build --release --features c-api && strip -S target/release/libtinyasr.a
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:?usage: build.sh <output file>}"
mkdir -p "$(dirname "$out")"
clang -O2 -Wall -arch arm64 -mmacosx-version-min=13.0 -I"$here" "$here/lmx-tinyasr.c" "$here/libtinyasr.a" -o "$out"
strip -x "$out"
