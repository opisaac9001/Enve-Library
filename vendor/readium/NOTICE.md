# Readium Web

Enve’s EPUB reader bundles the [Readium TypeScript Toolkit](https://github.com/readium/ts-toolkit). The build uses Navigator 2.19.0 and Shared 2.11.0. The npm lockfile records the toolkit’s resolved dependencies. The [Readium license](navigator.LICENSE) and related notices in this directory accompany the bundle.

Enve disables publication scripting in the bundled EPUB frame. The build changes are in [build-reader.mjs](../../tools/build-reader.mjs).
