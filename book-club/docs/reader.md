# Browser reader

Open a shared copy from the club's reading page. EPUBs use Foliate, PDFs use PDF.js, and audiobooks stream from the club server.

Your place is saved privately for that reading and copy. Sharing a percentage with the club is a separate setting. Replacing a copy does not transfer the saved place or passage links, and the reader does not sync with your personal Audiobookshelf or Grimmory account.

## Supported content

| Format | Limitations |
| --- | --- |
| EPUB | Up to 64 MB and 4,000 archive entries. No DRM, in-book search, scripts, audio/video, or media overlays. |
| PDF | One page at a time. No password-protected files, active links, forms, document scripts, or JPEG 2000 images. |
| Audiobook | Exact chapters and whole-book progress require timing from Audiobookshelf. Other multipart imports show progress within the current part until all part lengths are known. |

EPUB chapters must be well-formed XHTML. Malformed chapters show a notice. Inline SVG and SVG documents are excluded, though bitmap images wrapped in SVG are kept. External links become plain text and remote resources are not loaded. A download link remains available when the reader cannot open a file.

Some embedded browsers cannot load the EPUB reader's `blob:` frames. Open the page in Safari, Chrome, or Firefox, or download the book to another reader.

## Content isolation

The EPUB loader checks archive size and paths, then sanitizes markup and styles before passing them to Foliate. Each chapter has its own content security policy with scripts and network requests disabled.

The reader page allows the inline and `blob:` styles, images, fonts, and frames needed for layout. Its scripts must come from the same origin. `frame-ancestors 'self'` allows the page to frame its own chapters without allowing another site to embed it. Other application pages use the stricter default policy.

Saved positions and hosted copies require the Node runtime. The Cloudflare Worker does not provide the browser reader. Library versions, checksums, and licenses are in the [vendor notices](../public/vendor/NOTICE.md).
