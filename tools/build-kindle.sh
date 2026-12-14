#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
src=$(mktemp -d)
trap 'rm -rf "$src"' EXIT
tar -xzf vendor/libmobi/source.tar.gz -C "$src"
set --
for unit in buffer compression debug index memory meta miniz opf parse_rawml read structure util write xmlwriter; do
  set -- "$@" "$src/src/$unit.c"
done
"${WASI_SDK_PATH:?Set WASI_SDK_PATH to the WASI SDK root}/bin/clang" -O2 -mexec-model=reactor \
  -I"$src/src" -DUSE_XMLWRITER -DUSE_MINIZ -DMINIZ_NO_STDIO= -DMINIZ_NO_TIME= \
  -DMINIZ_NO_ARCHIVE_APIS= -DMINIZ_NO_ARCHIVE_WRITING_APIS= -DMINIZ_NO_ZLIB_COMPATIBLE_NAMES= \
  -Wl,--export=malloc,--export=convert,--max-memory=402653184,-z,stack-size=2097152,--strip-all \
  "$@" tools/kindle.c -o vendor/libmobi/kindle.wasm
