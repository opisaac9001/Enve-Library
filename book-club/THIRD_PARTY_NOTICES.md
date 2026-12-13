# Third-party notices

The Node service uses Node's built-in modules and has no runtime npm dependencies. Its browser reader includes the following libraries and resources. Preserve their notices and license files when redistributing the service or its Docker image.

| Component | Version or revision | License and notices |
| --- | --- | --- |
| Foliate | `6b11e1744346f60504b727984f7d42f0fef3ab54` | [MIT](public/vendor/foliate/LICENSE.txt) |
| zip.js | 2.7.52 | [BSD-3-Clause](public/vendor/zipjs/LICENSE.txt) |
| PDF.js | 4.7.76, build `8b73b828b` | [Apache-2.0](public/vendor/pdfjs/LICENSE.txt) |
| Adobe CMap resources | Bundled with PDF.js 4.7.76 | [CMap license](public/vendor/pdfjs/cmaps/LICENSE) |
| Foxit fonts | Bundled with PDF.js 4.7.76 | [BSD-3-Clause](public/vendor/pdfjs/standard_fonts/LICENSE_FOXIT) |
| Liberation fonts | Bundled with PDF.js 4.7.76 | [SIL Open Font License 1.1](public/vendor/pdfjs/standard_fonts/LICENSE_LIBERATION) |

[The vendored library inventory](public/vendor/NOTICE.md) records upstream sources, checksums, and the reader's security boundaries. The vendored files are unmodified.

Wrangler and its transitive packages are optional development tools for the Cloudflare Worker. Their pinned versions and package license metadata are recorded in [package-lock.json](package-lock.json). They are not installed in the homelab Docker image.

Screenshots use fictional profiles, original sample text, and generated book covers. The repository includes generated reader fixtures rather than downloaded books.
