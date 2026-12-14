# Kindle import

Enve Library uses [libmobi](https://github.com/bfabiszewski/libmobi/tree/906274205c11944b628da1c553b255acb1af7c55) by Bartek Fabiszewski and contributors under the [GNU Lesser General Public License version 3 or later](COPYING). See the accompanying [GNU GPL version 3](GPL-3.0) and the individual source files for copyright notices. The bundled miniz code is by Rich Geldreich and contributors. Its public domain dedication is included in src/miniz.c.

[source.tar.gz](source.tar.gz) contains the upstream src directory. Enve’s [in-memory adapter](../../tools/kindle.c) and [build script](../../tools/build-kindle.sh) produce kindle.wasm. The module does not enable book decryption. Silo Server’s mobitool build informed the choice of library and revision.

To rebuild or relink the module, install [WASI SDK 25](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-25), set `WASI_SDK_PATH` to its root and run `sh tools/build-kindle.sh` from the repository root. To substitute a modified library, repack its src directory as source.tar.gz first. Restart Enve after replacing the module. The worker reads it locally for each conversion.

The build links [wasi-libc](https://github.com/WebAssembly/wasi-libc/tree/574b88da4815) and LLVM compiler runtime support. Their [WASI notices](WASI-LICENSE), referenced license files and [compiler runtime license](compiler-rt-LICENSE) accompany the module. Legacy HTML is parsed with [parse5](../parse5/LICENSE) and [entities](../parse5/entities-LICENSE).
