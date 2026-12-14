#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ "$(uname -s)" = Darwin ] && command -v brew >/dev/null; then
  export PKG_CONFIG_PATH="$(brew --prefix libarchive)/lib/pkgconfig:${PKG_CONFIG_PATH:-}"
fi
pkg-config --exists libarchive || { echo "Install libarchive headers and pkg-config" >&2; exit 1; }
libs=$(pkg-config --libs libarchive)
if [ "$(uname -s)" = Darwin ]; then
  # Use the system dylib with the headers supplied by Homebrew.
  libs=-larchive
fi
mkdir -p generated
cc -std=c11 -Wall -Wextra -Werror -O2 comic-archive.c -o generated/comic-archive $(pkg-config --cflags libarchive) $libs
generated/comic-archive --probe
