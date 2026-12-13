# Contributing

Bug fixes, accessibility work, documentation, and focused features are welcome. For a large change, open a discussion first. Report security issues privately using [SECURITY.md](SECURITY.md).

## Run the tests

Use Node 24 or newer. The server and its tests need no npm installation:

```sh
npm test
npm run verify:release
```

For packaging changes, also run `node scripts/verify-release.mjs --docker`. Test browser changes in the browser and include screenshots in the pull request. The [integration guide](docs/integrations.md) covers the separate Worker tests.

For a disposable browser instance:

```sh
node test/fixtures/reader-lab.mjs --port 8799
```

It prints test credentials and serves generated EPUB, PDF, and audio fixtures on loopback. Ctrl-C removes its temporary data. Do not deploy this runner: it uses open registration and inexpensive password hashing for tests.

## Source layout

| Directory | Contents |
| --- | --- |
| `src/` | HTTP handlers and domain logic shared by both runtimes |
| `src/homelab/` | Node server, SQLite, catalogs, media, sessions, and maintenance tools |
| `public/` | Browser client and reader; no frontend build step |
| `migrations/` | Ordered SQL migrations |
| `protocol/` | API contract and OpenAPI document |
| `test/` | Tests and generated fixtures |

The development dependency override keeps Miniflare on a patched `ws` release (GHSA-37g9-w4hg-h9qr). Remove it once Wrangler includes a fixed version.

Use ES modules and follow the surrounding code. Add a migration rather than changing one already released. Update the protocol docs when API behavior changes. Vendored libraries should stay unmodified; an upstream update must include its notices and checksums.

Keep each pull request about one problem. Explain what changed and how you tested it. Use fictional data in tests and screenshots, and keep credentials, databases, shared books, and local configuration out of commits.

Contributions use the project's [AGPL-3.0-only license](LICENSE). You retain ownership of your contribution.
