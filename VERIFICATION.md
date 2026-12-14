# Validation on December 12, 2026

The integration lab used an isolated MariaDB database, Java 25, the bundled Grimmory backend, Node.js 26 and synthetic books. No production users or files were involved.

| Check | Result |
| --- | --- |
| Source build | Built the exported Grimmory backend offline with `./gradlew --offline --no-daemon bootJar`. Its 59 Java warnings also occur on the baseline build. |
| Live catalog | Imported eight EPUB titles. One had a companion M4B. A mobile request for a page of 200 returned all eight. The downloaded EPUB and a 20-byte audio range matched the original files. |
| Two sessions | Saved an EPUB locator at 37% and an audiobook offset at 55 seconds. A second session restored both values. Revocation and token rotation were checked separately. |
| Swift | A macOS command-line harness ran the player's discovery, password sign-in, refresh and logout functions against the live server with local definitions for the app's error and header helpers. A separate harness decoded 11 payloads using the Swift model declarations. |
| Android | A JVM harness used the player's compiled Android authentication client to discover the service and log in, then fetched Hearth with the resulting token. Ten live payloads decoded with the compiled Kotlin serializers. |
| Browser | Chrome signed in, opened Hearth, created a single-use invitation, nominated a book, voted and withdrew a vote, posted to a club, searched, downloaded an EPUB, resumed and paused audio, checked a note and the queue, switched between the dark and parchment themes, displayed the phone layout and signed out. |
| Automated coverage | Run `node --test test/*.test.mjs`. The original integration run passed 453 tests using local fixtures, FFmpeg and temporary SQLite databases. See the standalone checks below for newer runs. |
| Packaging | Docker Compose configuration validated. See the service parity checks below for the source export and image tests. |

These are service and protocol checks. Full device runs, offline reconciliation under network failures, production SSO, load testing and release validation remain outstanding. The test harnesses for private mobile clients are not part of this source distribution.

## Grimmory bookmarks and resume · December 14

A local Grimmory instance running the bundled backend served generated EPUB, PDF and MP3 files from two libraries. Chrome at 1320 and 390 pixels in both themes imported and undid the changes. The stored PDF position was page 2 with its bookmark at index 1. The recording resumed at 6,250 ms with a separate bookmark at 7,000 ms. The EPUB highlight kept the original quote and note without importing its CFI. The bookmark and position controls cleared on disconnect.

HTTP fixtures checked an EPUB with a chapter-relative path and chapter percentage against the destination reading order. A missing chapter was rejected. A two-track recording restored the second track at 513 ms and a bookmark 901 ms into that track. Changing a byte in the second track prevented both imports. A separate test covered Grimmory rounding a single recording’s duration to whole seconds. These tests did not cover a household-scale transfer or physical e-readers.

## Calibre-Web Automated reading history · December 14

Two isolated SQLite databases contained synthetic readers, statuses, shelves and a book. A second catalog built with Calibre’s upstream metadata schema produced identical JSON. The converter ran against offline files, with no live Calibre-Web Automated deployment. Tests compared source bytes, rejected a pending journal, protected existing output and split 5,003 memberships across two files. An ordinary reader imported a finished status and private collection. Another account saw neither. Repeating the same request and undoing it preserved account boundaries.

Chrome at 1320 and 390 pixels in both themes rejected an unrelated JSON file before sending it, showed the source status, matched the title and author, created a private collection and reversed the import. Browser runs used the converted fixture and a temporary standalone server.

## Calibre catalog import · December 14

Chrome at 1320 and 390 pixels in both themes used generated OPF sidecars and a temporary standalone library. Folder selection excluded an unrelated file. The outgoing request omitted custom metadata, rating, cover references and local paths. The browser rejected malformed XML before sending and identified a missing title after server validation. The reviewer selected an edition by title and author and applied tags, publisher and series with a fractional index. HTTP tests checked permission denial, an unavailable library and a locked publisher. A production Calibre-Web Automated database was not used.

## PDF annotations · December 14

Chrome at 1320 and 390 pixels in both themes imported a two-page PDF’s highlight, note and ink from a temporary Grimmory server alongside an MP3 bookmark and both resume positions. The source contained generated files and seeded EmbedPDF v1 records. The reader opened the saved highlight on page two. A phone-width run moved ink to trash and checked that it disappeared from the page. Undo cleared the remaining marks. Rotated pages and drawings made in older viewers still need comparison against the original viewer.

## Grimmory reading import · December 14

Chrome at 1320 and 390 pixels in both themes used a local HTTP fixture. A reader tried an incorrect password, disconnected, signed back in, reviewed a match, imported a rating and session and rolled the import back. The preview also flagged an unsupported status and a session with no file type. The browser checks then ran against the bundled Grimmory backend on Java 25 and a temporary MariaDB 12.2.2 database at both widths in both themes. A separate API check with a generated EPUB imported a 9/10 rating as 4½ stars, a read status, finish date, reading session, private shelf and membership. Undo cleared the rating. The source was an isolated local build.

Standalone HTTP tests separated media and personal connections, rejected revoked permissions and a session belonging to another book, and repeated the import without duplicating sessions or finish dates. A mixed EPUB and MP3 title placed each activity on the right edition. Undo removed both sessions and the new private collection while preserving a later rating.

## Private collection import · December 14

Standalone tests exercised private list creation, retries, name collisions, account isolation and undo after restart. A reader renamed one imported collection twice. Undo kept that collection and removed the untouched one. Backup tests distinguished playlists by account, library and media type, excluded them from catalog-only conversion, and checked older backups without playlist tables.

Chrome at 1300 and 390 pixels in both themes suggested distinct names for two identical labels and a reserved name. The preview wrote nothing. It rejected a case-only duplicate, accepted a new name, skipped the third list, created two private collections and undid both. Existing destinations merge membership only. New lists also retain playlist sequence as described below.

## Ordered collection playlists · December 14

- Live and SQLite backup fixtures included interleaved repeats, podcast episodes, excluded items and a second reader. Tests checked the 5,000-entry playlist and 20,000-entry transfer limits.
- A native import put an ebook between two occurrences of a recording. After restart, JSON exported positions 1 and 3 for that recording. Moving, repeating and deleting entries across a page boundary preserved unique membership. Access removal hid a book and blocked editing until access returned.
- Chrome at 1300 and 390 pixels in both themes handled a competing edit, then played the first recording, skipped the ebook and played the repeated recording. Playback position writes succeeded. This exercise used short generated audio.
- The optional client adapter returned four playlist details across two libraries to aioaudiobookshelf 0.2.2. The client read an audio item twice followed by an ebook. The same client created a private playlist, added and removed individual books and batches, renamed, described and reordered it, copied a collection and deleted the copy. HTTP tests checked cross-account isolation, atomic rejection of foreign books, mixed library order and restart recovery.

## Whole-library migration report · December 14

Chrome at 1320 and 390 pixels in both themes checked a synthetic Audiobookshelf source across three pages. Its 51 titles yielded 54 editions, with 50 ready ebooks, one unsupported ebook, three ready audiobooks and one extra file. The JSON download agreed with the preview. Filters, paging and links back to the source page worked. Existing picks and sharing confirmation survived the check. No copy was queued.

The report tests cover duplicate or missing titles, cancellation, changed scope and same-size replacements between passes. The optional file check detected a missing EPUB, same-length corruption and a damaged second audio track on a hidden edition. Restoring the original track cleared the error. Removing a retained MOBI flagged the copy despite an intact EPUB. A duplicate on a scanned mount counted as external and received no managed verification result. Chrome at both widths and in both themes filtered the report to the damaged edition, exported the two verified and one damaged result, and made no additional media downloads from the fixture. This verifies managed destination checksums. A live household transfer and comparison with original source bytes remain separate checks.

## Browser Readium

The reflowable EPUB reader was exercised in Chromium against an isolated Grimmory and MariaDB instance. Next-page navigation, publisher CSS, chapter selection and close/reopen worked in a two-chapter sample EPUB. The sample's publisher script and event handlers did not run. A separate native API session supplied an archive-relative locator with a fragment and chapter progression. Opening it on desktop did not overwrite it. A page turn saved a new locator, and a fresh phone-sized browser session restored it. The run did not use the installed iOS or Android app.

A fixed-layout sample was scanned by Grimmory with its original EPUB rendition metadata. Readium scaled its artwork on desktop and on a 390-pixel viewport. A desktop page turn saved an archive-relative chapter locator that restored on a fresh phone-sized browser session. The sample's publisher script did not execute. The live fixtures used left-to-right reading order.

The service tests cover denied EPUB access, changed edition IDs, fixed-layout metadata, private smart shelves and independent reading status, rating and progress. Live API checks exercised tag suggestions, combined tag filtering and a saved shelf search against Grimmory. Chromium verified creating, renaming, reopening and deleting a smart shelf, plus saving and clearing a rating. The live smart shelf list decoded with the iOS model and the shelf list and results page decoded with Android's compiled serializers.

Desktop Chrome created a bookmark and highlighted selected text. The native API returned the exact quote and chapter locator. A 390-pixel viewport restored those marks, edited a note and deleted a mark. A quote-only highlight written through the native API appeared in the browser and jumped to the correct passage in another chapter. The HTTP tests verified that a different user or a replaced edition could not retrieve the highlight and that saving a highlight left reading progress intact.

## Service parity checks

The standalone sign-in build passed 614 tests on macOS, 614 from the clean source export and 614 in the exported Linux image. No tests were skipped. The reader build and Docker Compose validation passed.

### Switching a mixed library, December 14

Two isolated Enve Library servers exercised a household move with a Project Gutenberg *Dracula* EPUB and a LibriVox *Alice* M4B. A background queue transferred the files. A separate reader import matched one text position and one listening position. The source was shut down and the destination restarted without an import URL. The exact Readium locator and the 2,263,789 ms audiobook offset survived. The optional Audiobookshelf playback endpoint returned the same location and both downloads matched the original bytes.

The Audiobookshelf and Grimmory transfer checks used source fixtures. An Audiobookshelf fixture supplied the same EPUB and M4B and one reader’s activity. A separate reading import restored one session, an 81,625 ms listening position and a bookmark at 23,500 ms. After restarting Enve without the source configured, the native API and the optional player endpoint returned the same position and mark. A production switch still needs a verified backup, a comparison of all source editions with the destination and a review of each reader’s data.

### Multi-page selection and conversion, December 14

In Chrome at 390 and 1320 pixels, both dark and parchment, an Audiobookshelf fixture offered 51 titles across three pages. The browser selected 50 ready ebooks, three audiobooks or both. Cancelling during page two left the selection unchanged. The combined selection required sharing confirmation again. The queue transferred 53 editions, excluding the missing file. In a separate run, two ebooks shared a title. The queue held the second for comparison, copied the other 52 and retained one saved pick.

A local source implementing the Grimmory API supplied *War and Peace* as MOBI and two AZW3 and FictionBook examples. The EPUB manifests contained 395, 12 and 2 reading-order entries. All three original downloads were byte-identical to the fixture files. The tests cover oversized conversions on both sources, inconsistent format labels, changes to the audience and source, and an existing match that must halt the transfer.

The expanded suite passed all 857 tests in the checkout, clean export and exported Linux image with no skips. The first Linux run could not read the new queue review test. After correcting its file permissions the full rerun passed. The packaged server served the updated migration interface and advertised the queue and optional client features. Compose validation, reader build and whitespace checks passed. Docker reported its existing legacy builder deprecation warning.

### Background transfers and audiobook clients, December 14

Chrome started a two-edition queue with a Project Gutenberg EPUB of *Dracula* and the LibriVox *Alice* M4B. The source paused its first download. Closing the initiating tab and opening Migration in another tab restored the in-flight job. In dark mode the server copied both editions. In parchment, stopping during the first download saved one edition. Both paths passed at 390 and 1320 pixels with one queue request per run and no page errors. The Audiobookshelf test server separately exercised both formats on one source item, changed files, saved picks, logout during download and a single rollback run.

A separate test used 500 distinct generated EPUBs across 20 pages. After a single queue request, all 500 destination downloads matched the source SHA-256 values. Every preview page identified the transferred editions, one run covered the entire batch and the saved selection was empty. This checks limits and integrity. It does not measure transfer speeds for full-size books over network storage.

The Python client `aioaudiobookshelf` 0.2.2 signed in, refreshed, paged three titles including *Frankenstein*, fetched details and both EPUB covers, played a byte range, saved and reopened a session, edited and deleted bookmarks and synchronized old offline history. SHA-256 matched all three original files. The native API retained the newer 42,500 ms position. Automated checks also covered multi-track offsets, duplicate syncs, access boundaries, reset conflicts and bookmark persistence. No physical devices or personal libraries were used.

All 845 tests passed in the working checkout, clean export and Linux image with no skips. The reader build, Compose configuration and whitespace checks passed. An isolated Linux container started with the adapter enabled and served sign-in, library discovery and the matching migration interface.

### Kindle and FictionBook imports, December 14

A standalone server imported the Standard Ebooks edition of *War and Peace* from MOBI. Chrome at 1350, 390 and 320 pixels showed 393 contents entries. Chapter selection, a page turn, close and reopen restored a Readium locator in Chapter I. The original download matched the input byte for byte. Desktop and phone layouts also displayed title-page images, Chinese AZW3 text and FB2 chapters. An encrypted upload failed and a second selection completed without creating duplicates.

Writing a new title into each EPUB kept the original source untouched. Uploading the same original still returned the same catalog entry. Undo restored the initial EPUB. A backup restored all three source files and all three EPUBs byte for byte. Tests covered read-only source renames, a missing file, promotion to managed storage, BookDrop, rejected downloads, range requests, invalid input, conversion limits, notes and chapter links. A PalmDOC sample also exercised the AZW extension. No separate retail AZW edition was tested.

The Kindle module rebuilt from the exported source and matched the shipped WebAssembly binary. Isolated Linux and macOS conversions of *War and Peace* produced identical contents for all 404 archive entries. ZIP compression differed between zlib versions. Enve recognizes repeat source imports by the original file hash. These checks do not establish layout fidelity for every edition or playback on a native device.

All 836 tests passed with zero skips in the checkout, clean export and exported Linux image. The reader build, Compose validation and whitespace checks passed. The isolated image served the updated application, upload script and stylesheet byte for byte. The README opening fit at 1080 and 390 pixels and all 257 screenshot links matched the export. Docker repeated its existing legacy builder warning.

### Activity calendar and genre trends, December 14

All 823 tests passed with zero skips in the checkout, clean source export and Linux image. The reader build, Compose configuration and whitespace checks passed. The image served both scripts and the stylesheet byte for byte with external networking disabled. Docker reported the existing legacy builder deprecation.

Chrome exercised a standalone server with five Project Gutenberg ebooks, LibriVox audio, sample genres and 218 sample sessions. At 1350, 390 and 320 pixels the calendar fit both Sunday and Monday week starts. Checks covered both themes, keyboard navigation, range changes, filters, no activity, retry and shorter-range guidance. A delayed response after sign-out did not appear under the next account. API tests checked repeated submissions, access removal, scoped key denial, multiple genres, changed clocks and Santiago’s skipped midnight.

After restoring a snapshot to a fresh directory, the server rejected the old token. Signing in again returned an identical 365-day comparison for the owner (143 active days) and an empty one for the guest. Native device replay remains untested.

### Hourly activity and monthly finishes, December 14

All 825 tests passed with zero skips in the checkout, clean source export and exported Linux image. The reader build, Compose and whitespace checks passed. Docker repeated the existing legacy builder warning. The image served the three activity assets byte for byte. All 254 linked screenshots matched the export. The README opening and activity section fit at 1080 and 390 pixels.

Chrome at 1350, 390 and 320 pixels checked 24 local hours, Sunday and Monday week starts, weekday averages, the reading and listening filters and a year spanning 13 calendar months. A second account marked a book finished without recording any time. Its first finish appeared in the open report and disappeared after correcting the status to unread. Replaying a queued ten-minute session twice at desktop and phone widths added ten minutes once. The selected date and keyboard focus survived the live refresh. This exercised the browser queue with simulated failures and online events.

A direct import between two local Enve servers matched all 365 days, hours, genres and monthly totals across six reviewed editions with the same genre labels. The source had 218 sessions and 15 finishes. A second import wrote zero records. Undo restored 233 records with zero skips and left the source unchanged. The annual report also matched after a fresh snapshot restore.

A separate Audiobookshelf SQLite backup fixture and a simulated two-page API response each transferred one finish and 38 seconds of listening into the expected local hour, day and month. The API fixture placed the reader’s record after 200 records belonging to another account. Both imports rejected the unrelated recording’s position and skipped its bookmark. Reapplying and undoing each import preserved the expected totals. These checks used test accounts and did not contact a production server.

An in-memory SQLite run with 100,000 generated sessions on 500 books used ten catalog batches. Caching local hour boundaries within the request reduced a 365-day report from 619 to 324 ms for sessions up to about an hour. With every session set to 24 hours, it went from 8.18 seconds to 527 ms. Hourly totals and genre totals matched the calendar in both formats. These single local measurements exclude HTTP and disk latency.

### Embedding EPUB and comic covers, December 13

All 817 tests passed with zero skips on macOS, in the clean source export and in the exported Linux image. The reader build, Compose configuration and whitespace checks passed. Docker emitted the existing legacy builder deprecation. All 248 README screenshot references matched the export. The opening rendered at 1080 and 390 pixels.

Chrome on a 1320-pixel viewport [compared artwork](screenshots/WriteCover.png) in a managed Project Gutenberg copy of *A Tale of Two Cities*. Selecting all text fields left the cover unchecked. Changing the image during confirmation returned 409 and required a fresh selection. A 390-pixel parchment viewport [identified page 1](screenshots/WriteCoverPhone.png) of an archive of illustrations from the same book. The archive had no marked front cover. Both downloads retained the original entry order. Comparing decompressed bytes found exactly one changed image per book. Both original downloads matched after restore.

The exported Linux server wrote both covers and backed up four files. Recovery into an empty directory verified all four hashes. Restoring each edition in the server recovered its exact original download. A separate WebP comic test in the Linux image verified that the replacement page stayed WebP and the original could be recovered from backup and restored. The Mac FFmpeg build lacked the WebP encoder. The image served the updated script and stylesheet. The shared audio dialog also passed the LibriVox chapter comparison and restore checks again at both widths.

[Artwork tests](test/embedded-artwork.test.mjs) cover EPUB 2 and 3 references, reserved names and IDs, reading locators, stale approvals, isolated copies, a marked second page, numeric ordering, bookmarks, right-to-left reading, page dimensions, fallback covers and refused changes. Native client source checks covered iOS file identity and Android format and cover fields. Native caches, third-party readers and physical devices remain unverified.

### Writing chapters to audiobooks, December 13

All 812 tests passed with zero skips in the checkout, clean export and exported Linux image. The Readium build, Compose configuration and whitespace checks passed. Docker emitted its existing legacy builder deprecation. The running image served the updated dialog script and stylesheet. The README opening fit at 1080 and 390 pixels and all 246 screenshot references matched the export.

On a 1320-pixel Chrome viewport, an administrator [compared four chapters](screenshots/WriteChapters.png) in a managed LibriVox *Alice in Wonderland* M4B. Filtering showed only the two changed rows. A chapter-only write changed the opening title and moved the first act by 235 ms. The downloaded audio stream, MP4 tags and cover matched the input. A separate Linux image run wrote chapters, title, publisher and artwork together, then restored the exact original download.

At 390 pixels the [two-track MP3 preview](screenshots/WriteChaptersPhone.png) paged through 25 markers and carried the last chapter into the second file at zero. A concurrent edit returned 409. The refreshed chapter selection was unchecked. The new write preserved both track titles, and restoring the two files recovered their original hashes.

The maximum-count check used 500 short MP3 clips with distinct track titles and 2,000 markers. The write took about 47 seconds on local storage. A second preview showed no remaining chapter changes. The manifest kept the original playback revision and asset IDs. A backup included 1,000 files. Restoring it into an empty directory recovered every original hash. Restoring the original tracks in the live fixture kept the edited library chapter list. This checks file counts and recovery on small clips. Full-length albums on slower storage remain to be measured.

[Regression tests](test/audio-tags.test.mjs) cover time offsets and track boundaries, an MP3 with 270 markers and a long first title, long UTF-8 MP4 titles, refusal of a second audio stream, mixed-format writes, restart, restore, access checks and stale previews. ID3 frames can be stored out of time order. Enve sorts them by timestamp on read. The tests compare each track’s embedded chapters with the approved list.

Source checks covered the iOS Enve Library provider and Android manifest and playback models. Asset IDs, playback revision, library chapters and saved positions survive a write. Native apps and third-party player compatibility remain untested for these changes.

### Audiobook tag editing, December 13

All 810 tests passed with zero skips in the checkout, clean export and exported Linux image. Mutagen 1.47.0 ran locally and the container used Alpine’s 1.48.0 package. A separate run in the image verified the LibriVox M4B download after title, publisher and cover edits and checked the exact restored bytes. The Readium build, Compose configuration and whitespace checks passed. Docker reported the existing legacy builder deprecation. The image served the updated dialog and CSS byte for byte. Chrome checked 244 screenshot links and the interactive roadmap at desktop and phone widths. The iOS and Android playback and download paths were reviewed in source. Native device behavior remains untested.

At 1320 pixels, Chrome compared the original LibriVox artwork with a Project Gutenberg cover on a managed copy of *Alice in Wonderland*. Selecting only the cover and title kept the existing album and all four embedded chapters. The downloaded M4B had the same audio stream hash. Restoring the file returned the original 48,559,747 bytes with the same SHA-256 digest.

At 390 pixels, a two-track MP3 upload used clips from the same recording. A concurrent catalog change returned 409. The dialog kept the unchanged cover choice and required selecting the new album title again. Both tracks received the album and artwork while retaining their individual titles. Restoring returned both original files.

A 408 MiB ALAC copy tested an edit during staging, session revocation, explicit cancellation and a competing writer. The stale request returned 409, the revoked session returned 401, a competing writer returned 409 and cancellation removed its working directory. All retained the original hash. A subsequent write and restore succeeded. A range request with a pre-edit ETag and `If-Range` restarted from the full new file. A client that omits the validator must restart its download after an edit.

A separate 500-track upload used two-second MP3 clips with distinct titles. All 500 album tags changed in one operation. The manifest retained its asset IDs and chapters. The snapshot contained 1,000 managed files. Recovery into an empty directory verified the original hashes for every track. Restoring on the server returned the starting manifest. This checks the track limit with small files. Full-size network storage remains untested.

[Service checks](test/audio-tags.test.mjs) include an editor without administrative permission, a stale cover, selective and repeated edits, independent chapter and bookmark changes, listening progress, a damaged track, a mixed-format album, snapshot creation and restoration after restart. The browser runs used temporary storage. No production media was modified.

### Early audiobook playback, December 13

All 808 tests passed in the checkout, clean export and exported Linux image with zero skips. The Readium build, Compose configuration and whitespace checks passed. Docker reported the existing legacy builder deprecation. The running image served both updated player modules byte for byte. Chrome checked 242 README screenshot links and the roadmap at desktop and phone widths. The API directory added one POST operation and retained all 383 existing operations. The iOS and Android playback contracts were checked against source. No mobile devices were used.

The local [baseline](#browser-playback-timing-december-13) took 23,172 ms to start the ALAC copy. With the same recording and muted Chrome, the player started from a two-minute MP3 section while the server continued converting the track. Each width used a fresh cache. These are single runs from the Play click to the first `playing` event.

| Chrome viewport | Original AAC | First ALAC playback | Seek to one hour during conversion | Reopen cached MP3 |
| --- | --- | --- | --- | --- |
| 1320 pixels, dark | 152 ms | 852 ms | 482 ms | 31 ms |
| 390 pixels, parchment | 164 ms | 916 ms including a pause and resume | 464 ms | 30 ms |

Both runs skipped forward during preparation, saved a bookmark at one hour, selected a chapter at 125.002 seconds, returned to the bookmark, crossed a section boundary at 1.5× speed and changed targets rapidly while paused. The player switched to the finished track at six minutes and a fresh session resumed at 1:15:12. Chrome released the temporary audio URLs. The browser checks did not measure audible gaps.

The scanner grouped an MP3 intro and two numbered M4A tracks. It kept M4Bs separate. A desktop browser uploaded the intro and two M4Bs in reverse order with **Upload audio tracks as one audiobook**. The dialog sorted all three and created one book. Both versions played from the MP3 into the ALAC section and then into direct AAC. Pausing at 271 seconds into the second track saved 276 seconds for the whole book. Reopening restored the same track and time.

While offline with a section already loaded, Chrome moved twice and queued only the latest position, 308 seconds into track two. Reconnection at desktop width saved it and a fresh session began at 313 seconds overall. At phone width a second session saved 321 seconds into track two before reconnection. The older write returned 409 and a fresh session resumed at 326 seconds overall. This covers position recovery within buffered audio. Additional files still require a connection.

A separate desktop run canceled a pending section. A simulated 403 during playback stopped the player and released the temporary URL. A simulated 422 on a section let the full conversion finish and play from the requested 1:15:12.

The server stages the source once. It allows one extra encoder for up to 15 seconds and retains only the latest section in memory. A generated tone checked timing in a full and a partial section. Revoking a session during encoding returned 401 while another listener received the same audio. A different offset returned 429 and succeeded on retry. Shutdown removed temporary files. Slower storage, other browsers and simultaneous conversions of different tracks remain limitations.

### Browser playback timing, December 13

One local Chrome run used a read-only scan of two copies of the same 1:40:57 LibriVox recording. The original 46 MiB AAC recording played directly. FFmpeg made a separate 408 MiB ALAC copy for the compatibility path. Measurements start at the Play click and end at the browser’s first `playing` event. They exclude hardware audio output. Chrome was muted.

| Path | Time to playing | Position and seeking |
| --- | --- | --- |
| Direct AAC | 166 ms | A seek to 1:00:00 finished in 9 ms. |
| First ALAC conversion | 23,172 ms | Forward 30 seconds during preparation started playback at 0:30. A seek to 1:00:00 finished in 4 ms. |
| Existing MP3 conversion | 45 ms | A new browser session resumed at 1:00:00. |

In this baseline run the server prepared and checked the whole recording before serving it. These timings establish a local baseline, with one listener and concurrent Linux tests. They do not predict startup on a network share or a slower host.

### Chapter lookup, December 13

All 804 tests passed in the checkout, clean source export and exported Linux image with zero skips. Readium, Compose and whitespace checks passed. The image served the five affected web assets byte for byte. Chrome checked the README opening and the interactive roadmap at two widths. All 242 distinct README screenshot links resolved in both copies. Docker reported the existing legacy builder deprecation warning.

[Desktop](screenshots/ChapterLookup.png) · [Phone](screenshots/ChapterLookupPhone.png) · [Chapter lookup tests](test/chapter-lookup.test.mjs)

The standalone editor follows the search and comparison workflow in Audiobookshelf 2.36.0 (`a06639886b7c`). The test used a private copy of the lab’s LibriVox *Alice in Wonderland* M4B, with the catalog title corrected on the copy. The recording runs 1:40:57.529 and has four markers. [Audnexus](https://audnex.us/) returned 14 chapters and 3:28:25.983 for US ASIN `B08T1MHW4N`. Neither replacement option was available. Cancel left the manifest unchanged. The live check establishes mismatch handling. A successful full replacement was tested with controlled responses.

Chrome at 1320 and 390 pixels in dark and parchment exercised per-library opt-in and explicit Search. A test recording checked the version without the intro and outro, discarding a replacement, preserving a custom 5.123-second start with names only, saving, viewing 125 markers across three pages, changing region and restoring the original. A separate edit invalidated an open draft, producing the expected 409. Reload fetched the newer list.

Service tests covered role and library restrictions, revocation during lookup, logout, incorrect ASIN and region, throttling, concurrent requests, malformed timelines and server failures. Save and restore kept playback, asset revision and bookmarks intact. The route directory retains 382 operations and adds one preview route. The existing iOS and Android playback contracts were checked in source. Mobile devices were excluded.

### Podcast discovery, December 13

All 798 tests passed with no skips in the checkout, clean source export and exported Linux image. The container served all four podcast assets byte for byte. Readium, Compose, whitespace checks, 240 distinct README screenshot links and the interactive roadmap at desktop and phone widths passed. Docker reported the existing legacy builder deprecation warning.

[Desktop](screenshots/PodcastDiscovery.png) · [Phone](screenshots/PodcastDiscoveryPhone.png) · [Discovery tests](test/podcast-directory.test.mjs)

Audiobookshelf 2.36.0 (`a06639886b7c`) informed the region, search and preview flow. A standalone Enve test server found eight eligible results for *Planet Money*. The publisher preview showed five episodes and left subscriptions empty. Subscribing indexed 355 episodes. An audio request returned HTTP 206 and exactly bytes 0–2047. Counts depend on region and date.

Chrome at 1320 and 390 pixels in dark and parchment checked result paging, preview, expanding the description, subscribing and reopening. Desktop audio advanced while searching. An isolated publisher and directory fixture checked a Canadian search, empty results, throttling, expired selections, a failed preview, retry, removal, resubscription and direct feed entry. Server tests covered account boundaries, restricted accounts, logout during a publisher request, malformed responses and duplicate submissions.

The route directory retained all 380 prior operations and added search and preview. Both Enve Book Player contracts were reviewed in source. No mobile devices or third-party RSS apps were exercised.

### File storage, December 13

All 792 tests passed in the checkout, clean source export and exported Linux image with no skips. The unprivileged container served the browser modules and stylesheet byte for byte. Readium, Compose, whitespace checks, all 238 README screenshot references and the interactive roadmap at two widths passed. Docker reported the existing legacy builder deprecation warning. The 380 operations include the previous 378 plus two administrator routes. Source review covered Enve Book Player file selection and audiobook manifests on both platforms. Native devices were excluded.

[Desktop](screenshots/StorageSource.png) · [Phone](screenshots/StorageSourcePhone.png) · [Offline fallback](screenshots/StorageFallbackPhone.png)

Chrome at 1320 and 390 pixels in dark and parchment used two Project Gutenberg copies of *Alice’s Adventures in Wonderland*. Checks covered a filename collision, insufficient space, a changed file between preview and confirmation, rapid operation changes, a partial batch, offline fallback and undo. The test moved the filing folder aside locally. Network stalls and physical disk failures remain untested.

A separate two-volume rehearsal interrupted a 48 MiB test file after 4,784,128 bytes. Restart removed the partial file and retry published an exact copy. After switching, a range read with the managed object temporarily absent succeeded. Replacing the organized file triggered fallback and returning to managed delivery succeeded. Revoking administrator permission during the second verification read returned 403 without saving a preference.

API tests served a Readium chapter, PDF download, comic image and range requests with the corresponding managed objects temporarily unavailable. A missing track blocked the whole audiobook switch. After switching, replacing one track used its managed original while the other track streamed from the organized folder. The manifest and Readium locator survived. Tests also covered restart, symlinks, replacement folders, permissions and rejecting another administrator’s preview. A deliberate SQLite trigger interrupted the second item in a batch, producing an expected HTTP 500. Neither preference changed and retry succeeded. Restoring the backup cleared folder preferences and kept the original bytes.

### Duplicate page checks, December 13

The checkout, clean source export and exported Linux image each passed 785 tests with no skips. Readium, the native archive build, Compose, whitespace checks, 235 README screenshot references and both roadmap widths passed. The unprivileged container served the duplicate review and combined listing modules byte for byte. Docker reported the existing legacy builder deprecation warning.

A separate check inside the Linux image processed the ten-page chapter, the 16 illustrations and a generated 2,000-page text PDF. The server rejected 2,001 pages. Large scans can still reach the time limit. Starting without Poppler removed the PDF comparison capability and flagged the missing tools in Server health. Comic comparison remained available.

[Comic comparison](screenshots/VerifyComic.png) · [PDF comparison](screenshots/VerifyPDFPhone.png)

The browser checks used a ten-page PDF made from a Project Gutenberg chapter of *Alice’s Adventures in Wonderland* and two CBZ archives of 16 illustrations from *A Tale of Two Cities*. A local test account supplied matching catalog fields. Chrome at 1320 and 390 pixels in dark and parchment showed the comparison results. A simulated timeout and a file change after preview each cleared the confirmation. Changing metadata refreshed the preview. Switching copies, restarting and separating the listings preserved both book IDs.

Chrome also tested delayed writes at both sizes in both themes. With progress requests interrupted, the reader queued page 2. Another session combined the listings. Reconnection saved page 2 against the original file and left the main copy untouched. After separation, a newer server position at page 6 survived the queued page 3 write. The queue emptied in both cases. A separate range request test downloaded each file in thirds before combination, after combination and after undo. The three responses reassembled into the exact original PDF or CBZ.

A separate local test scanned 20 discs with 25 short MP3 tracks each and uploaded two 500-track albums. It accepted retagged copies, rejected a change in the last track and compared all three manifests before combination, after combination and after undo. The initial three-second test wait expired. Polling until the scan finished allowed the test to complete in 136 seconds without changing server limits. Full-length recordings and network shares still need testing.

API tests cover changes to text layers, graphics, geometry, page count and order, unreadable PDFs, scanned files, repacked comics, damaged pages and download after combining. Archive tests compare CBR and solid CB7 against CBZ in reading order. The 378 advertised operations are unchanged. Native app contracts received a source review only. The checks do not establish visual identity at arbitrary magnification, equivalence of interactive PDFs or compatibility with every archive producer.

### Coordinated rollback, December 13

The working checkout, clean export and exported Linux image each passed 780 tests without skips. The Linux run used a 5 GiB temporary filesystem. The unprivileged container served the rollback modules and stylesheets byte for byte. Readium, Compose, whitespace checks, all 233 README screenshot references and the interactive roadmap at two widths passed. Docker reported its existing legacy builder deprecation warning.

[Desktop review](screenshots/MigrationRollback.png) · [Phone review](screenshots/MigrationRollbackPhone.png) · [Separate confirmations](screenshots/MigrationRollbackConsentPhone.png)

Chrome at 1320 and 390 pixels in dark and parchment themes exercised two transfers of Project Gutenberg editions of *Dracula* and *Pride and Prejudice* between isolated Enve servers. After restarting the destination with the source disconnected, the review protected the club pick until the administrator chose to close its private imported club. Changing permissions invalidated the review. A fresh confirmation hid both copies, closed the unused club and revoked one reader grant. Both source books remained available.

Another Chrome check at both widths paged through 27 copy runs and 26 grants. Changing runs cleared the review. Changing grant pages cleared choices and confirmations. A simulated HTTP 500 before the write left access intact. Dropping the HTTP response after a successful grant removal required a new review, which showed the removal. Unselected copies and the club stayed available.

A test database trigger interrupted the final membership deletion. The expected SQLite error produced an HTTP 500. The previous club, both copies, the grant and the original review revision remained intact. Retrying the request after removing the trigger succeeded. Other checks covered revoked invitations, private discussion, another reader’s club, later ratings, existing editions, an account’s last library, mismatched sources, older grants, stale pages and the 500-edition ceiling. Restoring the books required a separate action and left the revoked grant unchanged. Importing the original reading list created a new club.

An isolated catalog fixture exercised 500 editions across 25 runs and 9,999 grants. The final page held 24 grants. The server hid all 500 copies, revoked exactly those 24 grants, rejected a stale retry and returned the new final page. One local run measured 122 ms to review and 126 ms to apply. The exercise used synthetic database records and did not measure disk transfers.

A verified snapshot restored into empty storage preserved the books, private club list and grant. The restored server rejected both the previous login and the old review. After a fresh review, all three changes succeeded while both original servers retained the books, club and reader access.

Separate HTTP fixtures simulated Grimmory and Audiobookshelf. Each flow granted access, copied an edition, restarted without the provider and rolled back the grant and copy together. Live third-party installations still need a check.

The two administrator operations bring the route directory to 378 across modes. Existing client operations remain available. Device acceptance, coordinated rollback across library pairs, account creation and recovery of shared clubs remain open.

### Reader access grants, December 13

[Desktop review](screenshots/MigrationGrant.png) · [Phone review](screenshots/MigrationGrantPhone.png) · [Offline removal](screenshots/MigrationGrantUndoPhone.png)

The working checkout, clean source export and rebuilt Linux image each passed 773 tests without skips. The Linux suite used a 5 GiB temporary filesystem. Docker emitted its existing legacy builder deprecation warning. Readium built successfully. Compose validation, whitespace checks, all 230 README screenshot links and roadmap navigation in Chrome at two widths passed.

The first Linux run exposed an owner-only browser module. Both the new grant module and the earlier combined-copy module now have readable file modes. The Docker build sets read permissions on all web assets. A check inside the rebuilt image confirmed that the unprivileged service account could read every browser file. A separate container served the migration scripts, migration stylesheet and combined-copy script over HTTP. Responses matched the packaged files byte for byte.

Chrome at 1320 and 390 pixels in dark and parchment themes linked two test accounts on separate standalone servers. The destination contained the Project Gutenberg edition of *Dracula*. Canceling the review left access unchanged. Changing local privileges invalidated the open review. A new review showed the changed privileges. Confirming granted access without copying a file. After restarting with no source configured, removing the grant denied library access to the same reader session. At both widths a separate test showed a download conflict explanation in place of the grant checkbox when the source could not confirm download rights.

A second browser run seeded 27 active grants across two pages. Selecting every row on the first page would have left one reader without a library. The screen blocked removal until a grant was deselected and consent renewed. Removing 24 assignments left three grants. The retained library for that reader could no longer be selected for removal.

An isolated database with 9,999 active grants exercised 400 pages through the API. Undo refused an ID from the wrong page and an outdated selection. Removing the first 25 grants left 9,974 and requesting the old last page returned the new last page.

HTTP tests used two Enve servers and simulated Audiobookshelf and Grimmory sources. They covered guest, demo, tag and explicit-content restrictions, lost access, changed download rights, session isolation, simultaneous selection of two libraries for one reader and manual removal followed by reassignment. Revocation invalidated the affected API key. A key for another library still worked, and the reader’s private rating survived.

An isolated restore of a verified snapshot rejected an old login and retained the grant and the reader’s private rating. Removing the granting administrator in that restored copy invalidated the previous review. A second administrator could refresh and revoke the grant without the source server. The book remained available to that administrator and the original installation was unchanged.

The four new administrator operations bring the route directory to 376 across modes. The existing iOS and Android connections still use `auth/me`. Device acceptance, live third-party servers, restoring a complete household migration and mapping restricted readers remain unverified.

### Combining copies, December 13

The working checkout, clean source export and exported Linux image each passed 767 tests without skips. The Linux tests used a 5 GiB temporary filesystem. Docker reported its existing legacy builder deprecation warning. The Readium build, Compose configuration, whitespace checks, 227 README screenshot references and roadmap navigation at two widths passed.

Chrome opened two copies of the Project Gutenberg edition of *Alice’s Adventures in Wonderland* in isolated standalone libraries at 1320 and 390 pixels in dark and parchment themes. Switching the main copy cleared the preview. A concurrent edit required a new preview. Combining kept one catalog result, linked both book pages and survived restart. Canceling undo kept the combination intact. Confirming undo restored both listings. The same browser flow passed for two retagged MP3 fixtures.

An isolated snapshot restored to empty storage rejected the old session. A fresh login could download both EPUBs byte for byte by ID before visiting the book pages and undo the restored combination. The original test found a missing file lookup for unvisited copies. The revised download path checks current access for those links. Tests confirmed denial after revoking download permission or removing library access.

A separate 12-track check compared an indexed two-disc recording with two managed uploads. Retagged audio combined, different audio in the last track failed verification, and all three manifests stayed identical before and after undo. A catalog exercise seeded 29,998 Gutenberg metadata rows and 4,000 additional copy rows. Browse, search, contributor totals, first and last pages, a private shelf of 4,000 original IDs and the last of 400 history pages passed. This exercise measured catalog behavior without reading the media.

Existing IDs and playback contracts remain in use. The two additional operations bring the directory to 372 across both modes. Native app acceptance, production storage, very large recordings, physical deduplication and content verification for PDF and comic files remain open.

### Finding moved editions, December 13

The local checkout and clean source export passed 759 tests without skips. The Readium build, Compose configuration, whitespace checks, 224 README screenshot references and roadmap navigation at two widths passed. The initial Linux test container had 3.5 GiB free and six audio export tests returned HTTP 507. The same image passed all 759 tests without skips on a 5 GiB temporary filesystem. Docker reported its existing legacy builder deprecation warning. The export space check was unchanged.

Two isolated Enve Library servers exercised recovery after a destination restart and 60 new source titles pushed an edition past adjacent pages. Chrome restored the selected edition by fingerprint, required fresh confirmation, saved the current page and copied the original exactly once. At 1320 and 390 pixels, dark and parchment themes passed. Additional checks stopped a pending search, changed the manual selection and simulated a second session removing a saved item without changing the batch version. On a separate 575-title run, the original edition moved from page 1 to page 23. Two additional passes found it and one confirmed copy reached the destination. The tests also cover a 48-page source, partial matches, skipped and copied entries, a rejected audience change and cancellation without committing partial results.

An isolated backup and restore check used two Project Gutenberg EPUBs and example contributor and series labels. A clean server rejected the old session. A new login could reopen a shelf combining the person, role, library and series group. Only the intended book matched and its download was byte-identical to the original.

### Same-name series, December 13

All 757 tests passed locally, in the clean export and in the exported Linux image. No tests were skipped. The reader build, Compose configuration and 224 README screenshot references passed. The route directory retained all 366 earlier operations and added four across People and series.

Chrome at 1320 and 390 pixels in both themes used six real Gutenberg EPUBs with example series names and volume numbers. An administrator split three editions into a labeled series, checked two distinct gaps, saved and edited an EPUB shelf in one library, and returned the editions to the original series. A stale preview reloaded and a reader could not assign editions.

Server tests exercise access restrictions, scoped keys, eight-group paging, duplicate editions, conflicting totals, label removal on rename, smart shelf membership, facet counts, export preview and adjacent comic issues. With two generated MP3s, the previous RSS enclosure returned 404 after reassignment. After restart the two feeds still contained only their own recordings. Returning the recording invalidated its separated link.

A local SQLite fixture used titles and authors from 29,998 Gutenberg editions with generated ten-volume series assignments. Single requests for the first page, page 374, a search and a volume list took 29, 40, 24 and 15 ms. This measured metadata queries on one machine without concurrent readers.

### Contributor directory, December 13

All 752 tests passed in the checkout, clean source export and exported Linux image without skips. The reader build, Compose configuration, whitespace checks and 222 README screenshot references passed.

Chrome at 1320 and 390 pixels in dark and parchment themes opened People, filtered by library, name and role, followed book links, saved a Charles Dickens shelf and edited its filters. The screenshots use isolated copies of Project Gutenberg books from the test library. A separate fixture exercised same-name credits, a stale review, reassignment, reversal and restricted reader access.

In an isolated SQLite catalog with title and author metadata from 29,998 Gutenberg editions, the initial upgrade took 217 ms and indexed 11,884 names. The first and last directory pages took 64 and 71 ms. A filtered author search took 39 ms. The first two pages of 61 Dickens titles took 2 ms each with no overlap. These single local measurements exclude media transfer and concurrent load.

API checks cover three narrators on a multi-disc import, comic roles, library-scoped keys, changed grants, missing and returning files, restart, smart shelf updates and rejection of stale or out-of-page assignments. The route directory retains the prior 366 operations and adds three. No devices were used.

### Organized copies, December 13

All 746 tests passed in the working checkout, clean source export and exported Linux image with no skips. The reader build, Compose validation, whitespace checks and 220 README screenshot references passed. The Linux suite used the earlier transfer assertion. A targeted Linux rerun passed 39 tests covering transfers, duplicates, filing and backup recovery with the updated assertion, which verifies the ISO creation timestamp separately so that fractional seconds cannot be mistaken for a private rating.

The API directory retains the previous 342 operations and lists 24 more, including previously omitted routes. The sign-in response kept the iOS and Android fields for identity and yearly reading goals. No native devices were used.

Chrome exercised book details and Discover table selections at 390 and 1320 pixels in dark and parchment. Two copies of *Alice’s Adventures in Wonderland* produced a filename collision. Including the book ID resolved it. A file added between preview and confirmation blocked the stale request. A new preview kept that file and copied only the other edition. The bytes matched the uploads.

An isolated macOS process copied a 48 MiB test file between different volumes. A forced stop after 2,359,296 bytes left only the private staging file. After restart, Enve cleared that file, copied the original successfully and identified the matching copy on another preview. A mixed MP3 and FLAC test preserved track order, copied two missing files and left playback unchanged. Tests also covered conflicting requests, changed metadata, altered bytes, permission checks, symlinks and overlapping destinations.

Five requests with instrumented HTTP responses confirmed a 30-minute idle timeout on preview and apply. Simulated low space and an unsupported hard link left the output folder empty. A browser response reporting no free space disabled both confirmation and copying.

A Linux test exposed a backup worker opening a stream after cancellation. In a separate 50-run stress check, 24 worker errors left partial folders before the fix. The repeat had 49 cancellations, one completed backup, no worker errors and no partial folders. The regression test cancels between managed files. Restored databases omit temporary filing records.

These checks cover independent copies. Active media stays in managed storage. Network filesystems and power failure during filesystem operations remain unverified.

### Duplicate metadata and undo, December 13

All 740 tests passed in the working checkout, clean export and exported Linux image with no skips. The reader build, Compose validation, whitespace checks and 218 README screenshot references passed.

Chrome at 390 and 1320 pixels in both themes used two test copies of the Project Gutenberg edition of *Alice’s Adventures in Wonderland*. Changing the destination cleared selected fields. A concurrent edit blocked copying and refreshed the preview. A second attempt copied tags and a description while respecting a locked genre. After a restart and a later edit, undo restored only the tags. Desktop Chrome paged through eleven merges.

HTTP tests checked access loss, private history, locked and edited fields, simultaneous submissions, cross-library pairs, conflicting edition evidence and restart recovery. Two readers kept independent positions, ratings and private collection access. Original files and book IDs remained separate. These checks cover metadata reconciliation only.

### Transfer history and duplicate review, December 13

All 733 tests passed in the working checkout, clean export and exported Linux image with no skips. The reader build, Compose validation and whitespace checks passed.

Two isolated Enve Library instances transferred a PDF and EPUB in a single queue. In Chrome at 1320 and 390 pixels in dark and parchment themes, a changed reader list forced a fresh confirmation. Undo hid one copy. After restarting without a migration source, restore brought it back. A separate comparison exercised skipping a matching EPUB, restarting, undoing the skip and copying again. The library kept a single copy.

The same browser checks ran with copies of *Alice’s Adventures in Wonderland* and *The Picture of Dorian Gray* from the test library. A separate preview with 30,000 temporary records counted six local matches for each of 25 incoming books, returning five per title. These local checks do not establish a production capacity limit.

Chrome also saved the last of 25 titles, restarted the destination and added a new title to the source. Resume located the original on the next page, required fresh confirmation and copied only that edition. Tests covered changes to the audience and catalog size between pages.

API tests checked download and stream denial, detection of a damaged ebook and a changed second audio track, preservation of chapter edits, protected ratings, invalid selections and recovery after removing the original administrator. Audiobookshelf fixtures covered prior source versions, hidden matches, saved selections and changed evidence. Tests used temporary media. Undo retains storage. Coordinated account and club rollback, recovery of older untracked copies and merging distinct records are outside these checks.

### Portable club reading lists, December 13

All 725 tests passed in the working checkout, clean export and exported Linux image with zero skips. Reader build, Compose validation and whitespace checks passed. The private test deployment kept all three media mounts read-only. The route directory listed 338 operations across modes. A preview in the 29,998-book Project Gutenberg library returned one candidate for *Cronache Letterarie* in 803 ms on a single run. The README previews use a sample club with real Gutenberg and LibriVox editions. No club was created in the gallery library.

Chrome downloaded a host list from a temporary standalone server and imported it under a reader account on another server. At 1320 and 390 pixels in both themes, malformed JSON was rejected, a title match required explicit confirmation and the upcoming meeting stayed with the current book. The new club started with one member and no posts. API tests checked unshared titles, a 205-read archive, ballot votes, repeated books, changed access, stale previews and duplicate submissions after restart.

### Reader links and direct history, December 13

The checkout, clean export and Linux image each passed all 721 tests with no skips. The reader build, Compose validation and whitespace check passed. Two isolated standalone servers exercised real Enve sign-ins with temporary accounts. Audiobookshelf and Grimmory checks in this group used HTTP fixtures.

Chrome at 1320 and 390 pixels in dark and parchment themes verified linking and unlinking a reader, searching by username, fresh sharing consent, a saved batch across restart and a single copy. The same widths and themes exercised a rejected source password, disconnect on source change, direct reading preview, import and undo. Tests checked source ID reuse, revoked access, duplicate links, restricted readers, session isolation, sign-out cleanup and the exact Readium locator, rating and private note.

A two-track test transferred edited chapters and resumed 513 ms into track two. Restoring file chapters left playback unchanged. Chrome previewed and copied edited chapters in both themes at both widths. Fixtures covered fractional Audiobookshelf seconds, Grimmory milliseconds, changes after preview, malformed or out-of-range chapters and protection of local chapters on duplicate audio. Live migrations of production households and transfer of club membership remain unverified.

### Resuming transfers and comparing readers, December 13

All 712 tests passed without skips in the checkout, the clean export and the exported Linux image. The reader build, Compose validation and whitespace check passed. The README opening rendered at 1080 and 390 pixels. All 212 screenshot references resolved in the export.

Two isolated Enve servers exercised a saved selection across a destination restart. Chrome signed in again, restored the edition, compared three reader access outcomes, required new sharing consent and copied the edition once. The workflow passed at 1320 and 390 pixels in both themes. In a second run with two saved editions, changing the source publisher of one edition made the browser skip it and transfer only the unchanged book.

Audiobookshelf and Grimmory HTTP fixtures checked source permissions, changed files, changed audience, pagination, expiry, account collisions, partial completion and hidden private fields. The comparison creates no reader or grant. A saved selection does not resume a partial file. Changed revisions require a fresh selection.

### Edition matching, December 13

All 708 matching build tests passed in the checkout, clean export and Linux image. The reader build and Compose validation passed.

The reference for the interaction and recording confidence curve was Audiobookshelf 2.39.0, particularly BookFinder, the Match tab, BookMatchCard and BatchQuickMatchModel. Enve implements them with its own catalog, providers and review jobs. The score describes similarity, not proof that two files are the same edition.

In a private lab with read-only book folders, Apple Books returned ten editions of *Dracula*. Searching Audible for *Alice in Wonderland* by Lewis Carroll returned ten recordings. The first differed from the catalog credit and ran 79 minutes longer. The review opened with no fields selected. Both searches and cover comparisons ran in dark and parchment themes at 1420 and 390 pixels. No live matches were applied.

Isolated browser runs at 1340 and 390 pixels covered the same themes, automatic search, reselecting candidates, editing and applying a single field and opening a two-book Quick Match job. Provider fixtures covered direct ASIN and ISBN requests, author-free fallback, ranking, conflicts, scope changes, cover access and review. Google Books used a test key and simulated responses.

On a 29,998-edition Gutenberg catalog, the import preview found *Cronache Letterarie* by title and author beyond the old 20,000-book cutoff and matched a renamed *Through the Looking-Glass* by fingerprint. The reading import and undo restored the original rating and position. An account without library access could not download that edition.

### Standalone library migration, December 13

A running instance of the bundled Grimmory backend with MariaDB and a separate Enve instance in integrated mode served two titles. One paired an EPUB with an M4B, the other used two MP3 tracks. The standalone destination opened each source in Chrome at 1260 × 936 and 390 × 844 in both themes. Eight runs checked preview without writes, invalidation after an access change, stop and resume, identical bytes in source order, repeat preview and credential clearing. These runs used the bundled backend. Other Grimmory versions still need independent checks.

A second reader imported a private Enve JSON export with verification. After re-export, the Readium locator, 0.625-second narration point and both 1,234 ms listening positions matched, including track two of the MP3. One rating remained on the primary edition. Source and destination probes differed by 48 ms for identical MP3s. The verified-file path allows up to 50 ms per track while requiring matching ordered SHA-256 hashes and byte lengths. The [migration tests](test/library-migration.test.mjs) also exercise a standalone source, source authorization, stale sessions, changed files, token renewal, redirects and undo.

### Real collection and playback, December 13

An isolated standalone Linux container mounted the lab’s classics, LibriVox and Project Gutenberg folders read-only. The small collection yielded 12 book editions and seven audio files with zero scan errors. The full recording and six individual act files share one edition group. The LibriVox recording uses the Alice ebook cover as a catalog override. A separate reader account with access to the small collection supplied the demonstration progress, ratings and goal. The README gallery uses Chrome with real EPUB and M4B content at desktop and 390-pixel phone widths.

The long recording description initially widened the phone layout. Wrapping it kept the player controls reachable. Closing playback while a scanned file opened also caused an unhandled stream abort on Linux. The server now closes canceled file handles and connects the stream error handler before returning the response. A [regression test](test/media-abort.test.mjs) covers cancellation before and after the stream opens. After restart, three consecutive phone-width runs switched from playing and pausing the audiobook to Readium in both themes during indexing. Chrome logged sandboxed frame and discarded blob messages. The pages rendered, with no uncaught page exceptions. No mobile devices were used.

### Large catalog checks, December 13

During a read-only scan past 20,000 editions, the administrator paged 20,000 records into the collection, fetched *Through the Looking-Glass*, compared bytes 500–799 with the downloaded file and restored a position using its SHA-256 fingerprint. Undo removed the imported position. The restricted reader could not download the same file. An exact match for every imported row avoids the full destination scan. At the time of this run, a title-based match was still limited to 20,000 destination books. The edition matching checks above cover the larger standalone path.

Paging now sorts the visible IDs before loading the requested records. In three alternating SQLite comparisons on the lab collection the median time for a 24-book page across libraries fell from 800 ms to 34 ms. For 100 records after an offset of 20,000 in one library the median fell from 619 ms to 54 ms. Both versions returned identical rows and ordering within each transaction. These timings cover the data query and row retrieval only. They exclude counting, JSON conversion, network, rendering and images. The [large import test](test/library-migration.test.mjs) exercises paging and verified position import at 20,001 records.

The completed Project Gutenberg scan visited 30,220 EPUBs and produced 29,998 catalog entries after matching identical content. It skipped a CSV and a JSON file, with no missing files or scan errors. A replacement Linux container opened the same database with all three source mounts still read-only. The administrator repeated paging, search, file range, position import and undo checks. The restricted reader still could not download the file. One search for *looking-glass* took 2.37 seconds across the tunnel. Search latency needs more work.

Chrome showed the [full catalog](screenshots/Gutenberg.png) and [Sherlock Holmes results](screenshots/GutenbergSearchPhone.png) at 1440 and 390 pixels. Three more 390-pixel runs switched from LibriVox playback to Readium in both themes without overflow or uncaught exceptions. The checkout, clean source export and Linux image each passed all 701 tests without skips. The reader build and Compose validation passed.

### Standalone Audiobookshelf media, December 13

An isolated Audiobookshelf 2.39.0 source under a URL prefix served a single M4B, an ordered two-track MP3 audiobook and an EPUB. A library-scoped key with download permission could see one of two book libraries. Chrome at 1260 × 936 and 390 × 844 in both themes previewed all three, confirmed that an intervening grant invalidated the review, stopped after one edition and resumed the other two from a fresh preview. All four resulting files matched the originals byte for byte through Enve download and audio asset requests. A repeat preview identified all three copies. Changing admin tabs cleared the key.

A second Enve account imported its Audiobookshelf data with the original source key. Exporting the result verified a 3,250 ms listening position, a 2,500 ms bookmark and one two-second session. Without Enve download access, an earlier run imported the session and finish but skipped the unverified position and bookmark. The [service tests](test/audiobookshelf-media.test.mjs) exercise paging, job ownership, source and invitation changes, denied downloads, redirects, short responses, invalid track order, scanned duplicates, restart and matching after a rename. Device playback and production-sized transfers remain unverified.

All 695 service tests passed without skips in the checkout, clean source export and Linux image. The reader build and Compose validation passed. Chrome repeated the four browser runs against the packaged image. Two additional local rehearsals revoked the Enve operator session mid-transfer and restarted the server during a partial response. Neither committed a partial edition. A fresh preview and retry after restart produced one copy. A separate preview exercise with three source titles and 20,000 synthetic destination records found the one matching title across ten runs without adding books or recording transfers. This did not measure a large source migration.

### Server health, December 13

Chrome opened **Administration → Server health** in both themes at 1260 × 936 and 390 × 844. The fixture had a missing source mount, a provider that returned HTTP 401 and a local BookDrop inbox. Opening the screen sent no POSTs. After the mount returned and a provider retest succeeded, the browser started a library scan, checked its result and ran the inbox task once. Each received exactly one POST. Checks included opening Plugins and Backups, recovering from a failed health fetch and paging forward and back across 27 libraries.

[Service tests](test/local-health.test.mjs) exercised admin authorization, a missing backup directory, source recovery, restricted task-manager access, omission of filesystem paths and credentials, provider failure persistence and recovery, and paging. Disk thresholds used simulated filesystem statistics. The tests did not fill a physical disk. Provider responses and mounts used local fixtures. The report covers current jobs and recent refreshes, with no background polling or provider checks on page load.

The Server health build passed all 688 tests in the working checkout, the clean source export and the Linux image built from that export. Each run had zero failures and zero skips. Chrome repeated the account removal scenarios against that image at both widths in both themes. It also confirmed the schema version, disk summary, installed tools and navigation to Backups.

### Club removal and database upgrades, December 13

Chrome exercised account removal at 390 × 844 and 1260 × 936 in dark and parchment against isolated standalone libraries. The administrator recovered from a failed review. A new member joined between review and removal. The server rejected the stale request, the browser cleared both decisions, and the administrator reviewed again. A single submission transferred a shared club and closed a separate one-person club. The old session returned 401, the new host retained access and the remaining reader stayed in the club. A separate removal without memberships also passed.

The [club tests](test/club-room.test.mjs) cover concurrent administrators, hidden discussion text, invalid or incomplete decisions, a changed sole-reader discussion, stale membership beyond the first 25 successors, private checkpoints after rejoining, cleanup of dependent records, retained shared posts and stable identifiers. Existing orphaned clubs from older builds still need a separate audit. No mobile device was used. The native club leave action retains its existing request and response shape.

The account and upgrade build passed 684 tests in the local checkout, clean export and exported Linux image with zero skips.

The [database tests](test/local-schema.test.mjs) interrupted a child process immediately before commit. SQLite recovered the version-zero tables, and two subsequent server starts preserved the discussion, manual checkpoint, meeting and attendance. The rehearsal used a private copy. The checks also covered newer databases, extra columns and unintended changes between catalog modes. An initial test renamed the SQLite file while recent changes could still be in the write-ahead log. Creating the fixture with SQLite’s snapshot operation fixed that race.

A network-isolated Linux container running the previous MVP image created a version-zero installation and a verified backup with two accounts, a managed EPUB, a Readium location, a shared club and a post above one reader’s checkpoint. The new image rehearsed the upgrade, then started against that installation. The previous image restored the pre-upgrade snapshot to a separate folder for rollback. The new image also restored and upgraded a separate copy of the old snapshot. Each run verified the database version, original EPUB bytes, user access, exact saved progression and discussion filtering. These are small synthetic installs. Large collections and production storage have not been tested.

### Standalone onboarding, clubs and resumable uploads, December 13

Chrome ran at 1260 × 936 and 390 × 844 with dark and parchment at each width. Every run started with an empty standalone data directory. An administrator used the setup code, created a reader invitation and uploaded an EPUB. A second browser session registered with its own password and joined a club using a separate single-use code. The host revoked the first club code before creating the one used to join.

The reader nominated a title and voted. The host set a finish date, scheduled and edited a meeting, checked the discussion, removed a post, cancelled the meeting and finished the read. The second session used the agenda, confirmed attendance and checked that a 50% post stayed hidden until the reader reached that checkpoint. The reader reopened the archived discussion. The host transferred ownership and left. Service tests include stale meeting changes, archive paging after restart, host permissions, revoked library access and expired account invitations.

Each run selected three disc folders, moved the last track to position two and interrupted the next transfer after one saved track. After a browser reload, reselecting the folder restored the reviewed order. The resulting chapter list matched that order. Separate service tests checked restart, mixed formats, original bytes, duplicate submission, revoked grants and changing a scanned album to managed storage. Native contracts were reviewed in the iOS and Android source. No mobile device was used.

**Packaged build.** Docker Compose configuration validation, JavaScript syntax checks and the Readium build passed. All 674 tests passed with zero skips on macOS, in the clean source export and in the Linux image built from that export. Browser verification used the bundled service on loopback and temporary data volumes without a Grimmory URL. The test programs used synthetic data. No external deployment was updated.

**Club access and privacy.** The exported Linux image repeated the Chrome flows above in both themes at both widths. The two readers saved separate notes. Removing a library assignment hid the active title and denied note access. After finishing, transferring the club and leaving, the remaining host paged forward and back through three pages of archived posts. Revoking that host's library access returned HTTP 404 for the archive entry and cleared the visible posts on refresh.

**Mixed libraries and recovery.** A clean container scanned an EPUB, PDF, CBZ, CBR, single MP3 and a folder containing two MP3 tracks. Chrome uploaded the same six titles into a separate library. The repeat scan after a container restart matched all six scanned books, added zero and retained twelve catalog entries across the two libraries. A custom cover and protected description survived. Case-insensitive tag search and a saved smart shelf returned the edited title. Both managed tracks matched their source bytes.

**Reading, offline replay and listening.** Chrome navigated a two-chapter Readium EPUB, saved a bookmark and highlighted a passage. A second session resumed the same chapter with an unchanged locator and reopened a CBR at page two after a two-page spread. Blocking the first session's progress write queued page four. A second session then saved page three. On reconnect the server classified the replay as superseded and kept page three. Seeking from the first audiobook track to 7,000 ms crossed onto part two. A new browser login after restart resumed at 0:07 on part two. The EPUB locator and a separately saved four-second narration position remained intact.

**Restore rehearsal.** A network-isolated Linux container started on a blank Docker volume. After enrollment, a restart left setup closed. A reader saw only one assigned library and could not download from the second. A manual snapshot was verified and restored to a fresh directory, then opened by a second server process. Book bytes, library assignments, a collection, private notes, a Readium locator, club membership, posts and checkpoint filtering survived. Both old sessions, the API key and unused club and reader invitations were rejected. A pending multi-track upload was cleared. The restore used two catalog entries sharing one managed EPUB. Large collections and production network mounts still need separate exercises.

**Corrections during validation.** Fixed malformed SQL string delimiters in the new invitation handler and ensured a scanned album converted to managed storage retains its track records. The browser checks now wait for post removal to finish, reopen the assigned loopback port after Docker restarts and load the edition under the same reader account before writing progress.

### Standalone request destinations and CBR, December 13

Chrome at 1260 × 936 in dark mode and 390 × 844 in parchment used separate temporary Enve servers and a local OPDS 2 catalog. Administrators made Comics the default ebook destination, switched between formats, changed the library to clear search results and requested a CBR. Pausing Comics after submission left the request pinned there. Both widths opened page two of a stored RAR4 issue and a compressed RAR5 issue. The downloaded archives matched the originals byte for byte. In a separate upload check, all 12 JPEG pages from four RAR5 examples matched the output from bsdtar.

Both widths discarded unsaved changes, handled a simultaneous settings change with HTTP 409, reloaded the current defaults and paused all ebook destinations while keeping audiobook requests available. Tests also cover restricted accounts, invalid configuration, multi-folder selection, restart, approval and import. Enve Book Player format and library contracts were checked in source only. No mobile device was used.

### Standalone audiobook request review, December 13

Chrome at 1260 × 936 in dark mode and 390 × 844 in parchment used isolated Enve servers with local Newznab and SABnzbd fixtures. Each administrator chose two recordings from a ZIP and one loose recording, excluded a trailer, reordered tracks, edited the title and confirmed the import. The M4B contained Sunrise, Fog and Shore at 0, 2 and 4 seconds. The playback API returned a 100-byte range. The original ZIP stayed byte-identical. A separate 500-track review moved track 500 to position 251, then switched back to a single MP3 import at each width. The large-list test exercised selection and ordering only.

A direct OPDS 2 download of a streamed FLAC without a sample count initially failed the duration check. After adding an FFmpeg packet scan, the same file imported and all 38,311 bytes matched on download. Tests cover changing or corrupt ZIPs, selection after restart, title precedence and scoped review. Mobile API checks used source only.

### Standalone request recovery and CBR reading, December 13

Chrome used a local OPDS 2 catalog and a separate standalone Enve instance at each width. At 1260 × 936 in dark mode, the first CBR returned HTTP 404. At 390 × 844 in parchment, the requester cancelled before download. In both cases the administrator selected another CBR, confirmed the new transfer and opened the request history after import. Each library contained one four-page comic. The browser advanced from page one to page two, and the downloaded archive matched all 302,158 source bytes.

The request tests cover revision and account checks, stale and expired choices, a destination change, release conflicts, transfer tags, linked readers, uncertain uploads, restart, history pagination and HTTP discovery. The catalog and downloader fixtures are local. This check used no mobile device or live downloader account.

### Standalone cover refresh, December 13

An isolated Enve instance with FFmpeg and synthetic Apple Books responses ran in Chrome at 1260 × 936 in dark mode and 390 × 844 in parchment. Both runs reordered cover providers, compared a CBZ's embedded cover with the pending JPEG and applied only the artwork. With a simulated preview error both views disabled the cover field and applied only the selected text metadata.

Live lookups for *Pride and Prejudice* by Jane Austen returned decodable artwork through Apple Books, Audible US and Open Library, including the Internet Archive redirects. All three returned ambiguous matches and required review. Google Books was tested with fixtures. Service tests cover source order, account isolation, auto-match, scheduled review, square audiobook artwork, retries, cancellation of stale approvals, locks, restart recovery, image size and host restrictions. Removing an administrator freed their staged images. Restarting without FFmpeg preserved prior previews and allowed text-only refreshes. Re-enabling FFmpeg restored image lookups with the same source order.

Both mobile provider sources were checked for cover availability. The existing book cover route and catalog field remain unchanged. Mobile builds and devices were excluded.

### Managed EPUB and CBZ metadata, December 13

All 640 tests passed on macOS, in a clean export and inside the exported Linux image with zero skips. The reader build and Compose validation passed. In the standalone browser reader, a four-page CBR advanced from page one to page two at 1260 pixels and resumed on page two in a separate 390-pixel session. Both sessions downloaded a byte-identical copy of the source archive.

Chrome on an isolated standalone Docker server reviewed an EPUB at 1260 × 936 in dark mode and a CBZ at 390 × 844 in parchment. Both flows cancelled a confirmation, rejected a stale write, deselected the changed field, wrote only the reviewed title, downloaded the updated archive and restored the exact original.

Tests covered independent library copies, duplicate detection, the original sidecar fingerprint, EPUB chapter bytes, ComicInfo credits, right-to-left pages and cover selection, reading locators, bookmarks, restarts, backup recovery and If-Range after a file changed. Non-administrators, scanned folders, managed CBR files, invalid XML, failing checksums and signature markers were excluded from writing. The iOS and Android provider sources recognize CBR, CBZ and CB7. No mobile builds or devices were used.

### Standalone SMTP book delivery, December 13

An isolated Enve Docker server sent one EPUB and one CBR to a local capture server using authenticated SMTP over TLS 1.3 on port 465. Chrome at 1260 × 936 in dark mode and 390 × 844 in parchment tested configuration, private addresses, confirmation, repeat blocking and provider removal. A provider edit after confirmation returned 409 before submission. Both captured messages had the intended recipient, filename and original attachment bytes. A separate API submission upgraded to TLS using STARTTLS on port 587, authenticated and delivered a byte-identical EPUB to a third local address. No external mail was sent.

Tests covered shared and private providers, mandatory TLS for passwords, rejected STARTTLS, relay refusal, connection loss after DATA, a database error after acceptance, the 18 MiB boundary, changed source files, library and account permissions, recipient defaults, restart and backup exclusions. All 634 tests passed locally, from a clean source export and in the packaged Linux image with no skips. The reader build and Compose validation passed.

The iOS and Android Enve provider sources were checked for delivery calls and account compatibility. Neither inspected client has a standalone delivery action. No mobile devices or simulators were used. Actual inbox delivery and provider-specific restrictions remain unverified.

### Standalone API keys and CBR delivery, December 13

Chrome at 1260 × 936 in dark mode and 390 × 844 in parchment used the menu against an isolated standalone Docker server. Both runs rejected a wrong password, created a key, closed the one-time display with Escape, reopened the list, paused, resumed, rotated and revoked the key. The key and password were absent from session and local storage. No mobile device was involved.

A separate HTTP client used each key without browser cookies. Both could read CBR credits and fetch the cover. The catalog-only key received 403 for the page manifest, first page and original archive. The download key read a page, fetched a byte range and downloaded a byte-identical CBR. Tests cover library boundaries, stale versions, adjacent issue isolation, audiobook tracks, forbidden account data, digest storage, expiry, the account limit, session withdrawal during confirmation, permission changes, password resets and backup exclusions.

The browser reader opened a four-page CBR, advanced from page two to page three and resumed on page three in a new phone-width session. At both widths an administrator granted a new reader permission to create keys without download access. The new reader could open the key form and had no download option.

The first Linux run exposed a timing issue in the interrupted upload test. It now waits for server cleanup after each interruption and checks the staging directory each time. The test passed 15 consecutive Linux runs. All 626 tests passed locally, from a clean export and in the exported Linux image with no skips. The reader build and Docker Compose validation passed. The iOS and Android account and format contracts were checked in source only. External catalog clients and production reverse proxies still need verification.

### Standalone OpenID Connect, December 13

An isolated Enve Docker server used Dex 2.43.1 over HTTPS with a confidential client and a temporary local certificate. Chrome at 1260 × 936 in dark mode and 390 × 844 in parchment rejected an incorrect library password, reviewed and linked a Dex identity, signed out, signed in again through Dex and disconnected. A subsequent provider login returned to the password screen. No Grimmory service was configured.

The API harness used both Enve Book Player callback payloads with Dex, a fresh PKCE challenge and the app redirect. Both obtained an Enve session, fetched the account and rotated the tokens. Callback replay and use of the rotated access token after disconnect were rejected. These were protocol checks. No mobile devices or simulators were used. Providers that require the authorization response issuer need native clients that relay `iss`. The current app payloads omit it.

Signed fixtures cover changed issuer, nonce, audience, authorized party, expiry, bad signature, browser cookie binding, cancellation, password resets during linking, conflicting identities, unavailable discovery and removal of sign-in links and pending reviews from backups. Production provider settings, signing key rollover and public proxy deployments still need verification.

### Standalone backup and recovery, December 13

Chrome at 1260 and 390 pixels created and verified private snapshots of a standalone Docker instance. Both widths saved a daily schedule, retained an unsaved change across job polling and showed the saved schedule after navigating away and back. An isolated second container used a read-only snapshot mount and a new data volume. The packaged CLI verified and restored the snapshot. The recovered server rejected the original bearer token and accepted a new login. The EPUB and FLAC downloads matched their original bytes. A club, a 25% reading position and the exact Readium quote survived. The book opened in Readium and the administrator saw setup instructions with backups unconfigured.

Service tests cover administrator checks, an overdue schedule, missed permissions, retention after failure, modified directories, manual copies, damaged database and media, symlinks, cancellation, interrupted staging, a separately mounted EPUB and both original tracks of a BookDrop import. The mobile login and refresh flows were checked in source only. Large production databases, network filesystems, physical disk failures and recovery of third-party services remain untested.

### EPUB speech, December 13

Chrome at 1260 and 390 pixels played eSpeak NG audio from the standalone Alpine Docker server. The active sentence was highlighted in Readium. A bookmark preserved the quote. Tests covered pause, resume after reopening, voice and speed persistence, sentence navigation across an empty section, replay, completion and the independent reading position. A separate desktop run used the local Samantha browser voice without requesting server audio. A manual turn interrupted it, reopening the speech bar preserved that page, and closing speech stopped the voice.

HTTP tests cover authorization after a library grant changes, competing revisions, a changed stamp, private positions across restarts and clearing the saved position. The server renders audio only from the edition's current chapter. Both mobile providers' existing text and narration contracts were reviewed in source. No mobile device was used. Other browsers, voice languages and complex publisher layouts need wider testing.

The reference review covered passage navigation in Silveran Reader at `669a56903316fa51bf9c2850bdc89d9bbcac37dc` and media overlay positioning in Storyteller at `027b41cc5ddfbb644fb367c5c6759154a116c613`. Storyteller's local branch had diverged, so the review used the fetched upstream revision without changing the local checkout.

### Comic credits, December 13

A standalone Docker server scanned a CBR with seven contributor roles and an EPUB from a read-only folder. Chrome at 1260 × 936 in dark mode and 390 × 844 in parchment displayed the ordered credits, refilled a blank role from ComicInfo while leaving a protected role empty, saved changes, filtered Discover by cover artist and switched to the EPUB without carrying over the comic fields. Both layouts kept the synopsis readable and the metadata dialog within the viewport.

API tests covered repeated and mixed-case credits, role inclusions and exclusions, smart shelves after restart, invalid edits, stale revisions, revoked library access, changed CBR files, catalog export, reviewed replacement with field protection and sidecar recovery. The source archive stayed byte-identical. A filtered CSV download kept the pencillers in order and preserved the accented translator name. The iOS and Android catalog models were checked in source only. All 618 tests passed on macOS, again in the clean export and in the packaged Linux image, with no skips.

### CBR, CB7 and standalone feed permissions, December 13

The standalone Docker service scanned a solid CB7 and accepted a CBR through browser upload. Chrome at 1260 and 390 pixels followed issue links across formats, switched page direction, opened two-page spreads, restored positions and bookmarks and retried interrupted page loads. Both widths created and revoked an OPDS key. The catalog included all three comic formats. CBR and CB7 downloads matched the source bytes. A second Docker run used four compressed RAR5 comics from the local Grimmory and Seeneva test collections. All 12 JPEG pages matched the independently extracted files byte for byte, including a nested directory and issues with missing or malformed ComicInfo. All four covers loaded and the original downloads matched. A metadata-only archive returned HTTP 422. Desktop Chrome turned to page two, then a fresh 390-pixel parchment session resumed at page two and reached page three.

Service tests checked stored RAR4 checksums, 7z encryption, mislabeled and malformed archives, natural sorting, concurrent requests, queued and active cancellation, scoped downloads, replaced sources and BookDrop imports. The helper runs up to two workers with 32 pending requests. Each has a 15-second CPU budget and a 20-second timeout. Linux caps address space at 384 MiB. macOS samples resident memory every 25 ms and can briefly exceed that limit. Large solid archives and older filename encodings need wider testing.

Standalone password confirmation now checks current account permissions. Tests grant OPDS browsing and downloading separately, change library access, withdraw OPDS access and revoke the key. Both browser widths also created a private RSS feed for a FLAC audiobook. Range requests returned the expected bytes and revocation invalidated the feed and audio links. Service tests checked link rotation. Mobile format and position contracts were checked in source only. No external reader or podcast client was used.

### Standalone CBZ reader, December 13

Chrome at 1260 pixels in dark mode and 390 pixels in parchment opened original four-page comics on a standalone Docker server. The run covered upload, folder scanning, page turns, manga direction, swiping, fit width, page jumps and invalid input. The two-page view kept the cover alone, reversed spreads in manga mode and preserved the selected page when switching views. Simulated network failures on a single page and one half of a spread kept the last good position until retry succeeded. Both widths saved and reopened a bookmark, resumed after closing, followed an adjacent issue link and switched to PDF.js and Readium without leftover comic controls.

Service tests covered BookDrop, natural order, ComicInfo fields, front covers, search, JPEG, WebP, GIF and PNG responses, range downloads, malformed archives and a damaged interior page. They also checked fractional issue numbers, missing issues, multiple editions, separate volumes and libraries, bookmark transfer, restart persistence, revoked access and replaced files. Mobile contracts were reviewed in source only.

### Standalone metadata recovery and scheduling, December 13

Chrome at 1260 and 390 pixels used a standalone Docker service with an EPUB, an audiobook and two local HTTP search plugins. With one source offline, both titles produced partial matches. A cancelled retry returned unresolved titles to the original job. After restarting Enve, a bulk retry and a separate single-title retry contacted only the failed plugin. Applying selected fields omitted the unchecked description. Dismissing the remaining partial match cleared that retry.

Both widths saved a time, checked the batch size limits, ran a one-title batch and turned the schedule off. The second run moved to the next book. A separate timed run fired without a browser session, held its match for review and advanced the due time by one day.

Service tests added 10,000 synthetic catalog rows and verified two disjoint 30-title batches. They also exercised partial and empty answers, interrupted retries, provider delays, changed books and settings, overlapping jobs, cancellation, owner isolation and revoked administrator access. The iOS and Android API contracts were checked in source only. Provider outages were simulated. Live quota behavior and sustained load remain unverified.

### Standalone edition providers, December 13

A standalone Docker service scanned a short synthetic MP3 tagged with the ASIN of a published recording and a sample EPUB. Desktop Chrome enabled Audible, selected the US region and reviewed a live result. The proposal flagged the differing title and runtime. Expanding the description, unchecking it and accepting other fields saved the narrator and publisher without the description. A separate public title search returned multiple recordings.

Chrome at 390 pixels used a simulated Google Books response and a test key file. The EPUB lookup sent the title and author to the Google adapter and the selected fields saved the volume ID, page count and publisher. Both browser widths checked that a missing key disables setup. Live Google Books access and other Audible regions remain unverified.

Tests cover mixed-library routing, locked narrators, competing performances, stale configuration, direct ID validation, ISBN conflicts, credential isolation, catalog export and matching an imported audio ASIN. The full suite passed 571 tests. Both mobile clients’ existing narrator and publisher fields were checked in source only.

### Changed editions, December 13

An isolated standalone server scanned twelve titles on a read-only mount, then scanned replacements at the same paths. Chrome at 1260 and 390 pixels paged through comparisons, reviewed an EPUB and a two-track MP3 audiobook and restored both comparisons to the pending list. A second session reviewed the same EPUB first. The browser rejected the stale decision and refreshed the counts. Source checksums stayed unchanged.

Service tests covered concurrent decisions, restart, access denial for a scan manager, changed metadata and files, separate libraries using the same relative paths, unreadable files and moved editions. Restoring the original EPUB recovered its catalog ID and exact Readium locator. The full suite passed 568 tests.

### Reviewed track order, December 13

Chrome at 1260 and 390 pixels opened a 35-track book, rejected position 36, moved track 35 to the front and reset it. Both layouts combined a different unnumbered folder, required confirmation, cleared confirmation after a move and saved an edited title. Keyboard and touch controls produced the expected order in the manifest, browser playback and chaptered M4B exports. After restart the second track resumed for both titles and all six managed tracks matched their source bytes. The untouched 35-track book remained pending.

Service tests cover groups spanning queue pages, denied access, a changed off-page member, stale or duplicate orders, cached track totals, unreadable recordings, mixed codecs, duplicate recognition and separate imports. The standalone run passed 565 tests. The player manifest and asset routes were checked against both app sources. No devices were used.

### Standalone multi-track BookDrop, December 13

An isolated Enve container scanned 40 tracks in a read-only inbox. Chrome at 1260 and 390 pixels opened a 35-track preview, checked its scrollable list and final track, cancelled it and reviewed a different audiobook. At desktop width the recording spanned two discs and mixed MP3 and FLAC. The narrow layout used two MP3s. Each review changed the title, imported one edition and played into the second track. FFprobe verified the names and order of all three chapters in the 15-second M4B and both chapters in the 10-second M4B.

Service tests removed the test inbox, restarted Enve, compared the returned media with every source byte, moved the book and checked a byte range from its FLAC track. Additional fixtures cover M4A chapter offsets, narrator order, stale previews, shortened sets, declared track totals, filename conflicts, duplicate imports and staging cleanup. Source review checked the manifest and asset routes used by both Enve Book Player clients. These checks did not run the mobile apps.

### Standalone source folders and library inboxes, December 13

Chrome at 1260 and 390 pixels used an isolated standalone Enve container with read-only media. An administrator browsed an approved root, connected a nested EPUB folder and an audiobook folder, changed watches, rescanned, cancelled a disconnect, confirmed it and reconnected. A library name edit survived those operations. File hashes and edition IDs stayed stable. A missing folder showed as unavailable. The shared inbox still listed all four test files.

With two library inboxes, both layouts checked switching with a selection, rescanning the chosen queue, recovering from a failed request and reviewing an import. The PDF and M4B went to the second library. The first queue kept its two EPUBs. Chrome saved and ran a schedule for the second library. After a server restart the queues, schedule, folder watches and five editions were still present.

FFmpeg fixtures covered loss of the first or last disc, a missing middle track, a shortened set, restart while incomplete and recovery. Recovered editions kept their IDs and the restored disc returned the expected byte range.

Automated checks cover folder pagination, symlinks, stale edits, overlapping sources, deployment grants, watch events, exact Readium locator recovery, separate schedules, failed mounts, restart persistence and revoked grants. Source review covered the iOS and Android discovery clients. No mobile devices or live collections were used. Large network shares remain untested.

### Standalone cover discovery, December 13

An isolated Enve container used Open Library with no other book server running. Chrome at 1260 pixels used a title and author for an EPUB. At 390 pixels it used an ISBN on an audiobook. Both workflows checked alternate covers, returning to the results, saving, reloading, closing during a pending search and restoring the source. The audiobook yielded a square preview. The desktop run also disabled and re-enabled search for one library.

Fixture tests cover provider opt-in, cross-account and cross-edition isolation, expired and stale results, policy revocation during a download, rejected redirects, thumbnail caching, ISBN-specific artwork, pagination, overlapping preview requests, provider backoff and malformed responses. Source checks confirmed that both Enve Book Player clients still use GET /books/{id}/cover. These checks exclude mobile devices and bulk provider lookups.

### Standalone sidecars and audiobook credits, December 13

Chrome at 1260 and 390 pixels used an isolated Enve container with four synthetic books and read-only input folders. An administrator enabled sidecars, wrote the catalog, preserved an unsaved setting during status refresh and retried a failed edition after resolving an external file edit. The metadata importer matched a saved JSON file, changed only the selected title, retained the newer publisher and regenerated the sidecar.

Both widths edited and protected two narrators in billing order. The catalog, second-narrator filter, playback metadata and JSON agreed. Opening an unrelated ebook cleared the narrator controls. The iOS and Android source contracts use string arrays in catalog results and objects with a name in audio details. No mobile devices were used.

Service fixtures cover stale settings, authorization, inaccessible libraries, wrong fingerprints, symlink rejection, queued work and abandoned cover recovery after restart, read-only artwork, lock preservation and a concurrent edit before confirmation. A two-disc audio fixture checks repeated names, embedded commas and narrator filters. Physical power loss and large network shares remain untested.

### Standalone library moves, December 13

With only Enve running, Chrome moved a managed EPUB at 1260 pixels and an M4B at 390 pixels. Both editions retained their IDs, tags, file versions and destination after a container restart. The EPUB kept a Readium position of 42% and the M4B kept a playback position of 1,300 ms and the same manifest revision. API tests verified old and new reader access, isolated private progress, stale reviews, revoked permission, duplicate names and contents, read-only skips and a same-size damaged file that stopped the whole batch.

Source checks covered the iOS and Android providers' discovery, session and file contracts. These checks did not exercise mobile devices or physical moves between volumes.

### Standalone BookDrop and scheduled scans, December 13

The standalone build passed 530 tests. In Docker, Enve ran with its own database, no upstream server and read-only inbox and library mounts. Chrome at 1260 and 390 pixels reviewed EPUBs and an M4B, retained selections over a rescan, applied tags, saved schedules and ran both scans. An edited schedule survived live status updates. An EPUB download and part of the audiobook matched the source bytes. After container restart, four tagged editions, two pending files, both enabled schedules and the original audio were intact.

A mixed batch imported one PDF, skipped a duplicate and kept a filename conflict pending. API tests covered missing folders, retry after renaming, stale previews, account and destination changes, disabled schedules after permission loss and startup with an invalid saved schedule. These checks used synthetic files. Large network mounts, full disks and abrupt power loss still need testing.

### Standalone artwork and Audiobookshelf migration, December 13

The working tree and clean source export each passed 524 Node tests with no skips. The reader build, Compose validation, browser module syntax checks and Docker build passed. Standalone cases cover stale changes, two editors saving the same revision, restricted and revoked access, a restart, missing and invalid images, square audiobook crops, unchanged media bytes, field locks and Enve JSON transfer. Folder tests include named art, a shared directory with ambiguous artwork and an ignored symbolic link.

Chrome at 1260 and 390 pixels exercised one Enve container with its own database and media. The desktop run compared EPUB covers, rejected a stale save and restored the original embedded image. At phone width, the audio editor replaced a custom image and removed it. At both widths, a scanned PDF returned to the same folder artwork after a custom replacement.

An isolated Audiobookshelf 2.39.0 instance supplied synthetic artwork for a live import. A separate backup supplied cover art at phone width. A reading-data backup restored a status, finish date, two-second listening session, 3.25-second position, bookmark at 2.5 seconds and membership in a private collection. Chrome checked the saved data through Enve and exercised undo at both widths. The iOS and Android provider sources use the same book cover URL and support the optional availability flag. No mobile devices were used.

After stopping the Audiobookshelf source and restarting the exported Enve container, the saved JPEG had the same SHA-256 digest, import history still showed the edition as updated and the audio stream returned the original bytes 20–83. The reading-data backup import and undo also passed at both widths with the source offline.

These checks do not establish remote provider cover search, changes to original files, production database migration or behavior under large concurrent workloads.

### Standalone metadata, December 13

The working tree passed 520 Node tests with no skips across both modes. Standalone tests covered provider consent, per-library overrides, new-book matching, cancellation, restart recovery, stale proposals and permissions. Refresh, bulk edits and catalog imports preserved protected fields while applying allowed changes.

An isolated Enve container used a synthetic search plugin without a Grimmory server. At 1260 and 390 pixels, Chrome configured field priorities, refreshed an uploaded EPUB, declined one proposed field, applied the others and protected fields in the editor. The API confirmed the saved changes. A separate single-title lookup for *Pride and Prejudice* by Jane Austen returned matching identifiers from Open Library and Apple Books.

These checks cover catalog edits. They do not validate cover replacement, writing metadata into media files or sidecars, sustained provider traffic, large production libraries or physical mobile devices.

### Standalone folder scans and audiobook ingestion, December 13

The working tree and clean export each passed 511 Node tests with no skips. The reader build, Compose validation and Git whitespace check passed. Standalone tests covered startup and manual scans, a new watched subdirectory, rescans after renaming files, missing and empty mounts, malformed media, symlinks, retained tags and Readium positions, permission boundaries, separate editions, numbered discs with embedded art and direct FLAC uploads.

The exported image ran alone with a read-only Docker volume of synthetic media. Chrome at 1260 and 390 pixels checked the administrator’s library ID and source count, ran a scan and opened the EPUB in Readium. Both layouts switched directly to audiobook playback, checked two chapter titles and the exact bytes in a range from the second track, and uploaded FLAC. After a container restart the rescan matched both books. No browser page errors occurred.

A separate writer added a directory containing an MP3 and an invalid EPUB to the same test volume. The open scan dialog updated without a manual scan. The new audiobook returned embedded JPEG artwork and the expected narrator. The report listed the invalid EPUB by name and both previous books still matched. A native API upload of a 1,074,790,444-byte WAV returned 201. Its manifest reported the exact size and a suffix range on the audio asset returned the expected last 12 bytes.

These checks used local test volumes. Network filesystem events, large production libraries, uploads at the full 8 GiB limit and physical mobile devices remain unverified.

### Standalone accounts, catalog and media, December 13

The Docker image built from the clean export bootstrapped a native administrator and created its account and catalog database. Grimmory and MariaDB were stopped and no upstream URL was configured. Chrome at 1260 pixels created a managed library, uploaded a synthetic EPUB and audiobook, and rendered the EPUB chapter with Readium. Chrome at 390 pixels fetched an exact audiobook byte range and played it. A configured OPDS 2 request then imported into the same native catalog and the download matched the original SHA-256.

The standalone integration test verified native sign-in, permission changes, library isolation, duplicate upload handling, Unicode tag search, private collection membership, EPUB resources and persisted catalog state after restarting without bootstrap credentials. The clean export passed all 505 Node tests. Docker Compose validation passed. Mobile provider routes were checked in source. Physical mobile devices were outside this test run.

### Duplicate review, December 13

Chrome at 1260 and 390 pixels scanned four records across four isolated Grimmory libraries and displayed potential duplicates, other formats, and other editions separately. Real EPUB streams produced both identical and different comparison results. A personal dismissal survived a new scan and a Docker restart, and could be restored from the Dismissed tab.

The browser grouped two copies and brought along an existing audio edition. The selected ebook became the main record even though its earlier group used the audiobook as main. Per-copy file IDs, highlights and Readium locators stayed intact. All 453 Node tests passed for the release source. The tests include ISBN normalization, private dismissals, scope changes and stale review rejection.

### Shared file storage, December 13

Desktop Chrome at 1260 pixels and a 390-pixel viewport shared the storage of two real EPUB fixtures across two Grimmory libraries on APFS through the exported Docker build. A fresh preview was required after the target’s modification time changed. A manager assigned to one of the libraries could not preview the cross-library pair. Both records, paths, file IDs, highlights and Readium locators survived. Editing the target after the exchange left the source bytes intact.

The native test passed on APFS. A separate Linux ARM64 VM test used a disposable Btrfs image to verify the reflink, preserved file mode and modification time, atomic exchange and an independent edit. Its overlay filesystem refused a reflink and both originals stayed intact. The existing two-format relocation workflow passed again after the filesystem operations began sharing a monitoring lock. All 454 Node tests passed in the clean source export.

### File relocation, December 13

Chrome at 1260 and 390 pixels moved grouped EPUB and M4B files through the Docker service and a rebuilt Grimmory backend. The destination files matched the originals byte for byte. File IDs, names, the saved Readium locator, the private highlight and the audiobook position survived. The phone run copied between two filesystems. The desktop run rejected a stale preview and moved a ready book beside a conflicting book without replacing the destination. A manager with only the destination assigned could see that destination but could neither preview the hidden source's titles nor select it as a destination. An overlapping library root was rejected before copying.

A separate watched-folder test moved a two-track audiobook with a supplementary file. Both tracks, its audio manifest, and its track-two resume point stayed intact. Rescanning showed the same book ID in the new library. All 450 Node tests passed in the clean export. The rebuilt Grimmory backend passed all 76 focused file-move regression tests.

### Hosted RSS, December 13

Chrome at 1260 and 390 pixels created audiobook, collection and library-scoped series feeds against bundled Grimmory. The feeds parsed as RSS, and enclosure byte ranges matched Enve’s signed-in audio endpoints. Removing an audiobook from a collection made its enclosure unavailable, and adding it back restored it. Renewal kept the link. Rotation invalidated its old feed and enclosures, including after a Docker restart. Revocation blocked the current link. Screenshots exclude the link itself.

The packaged phone workflow shared an MP3 saved by the podcast scheduler. The enclosure matched the original with the publisher offline and stopped serving when the next cached episode replaced it. The clean source export passed all 448 tests. These include permission loss, exact series membership, expiry, wrong-password throttling, and disconnecting a stream on revocation.

### Scheduled podcast downloads, December 13

Chrome at 1260 and 390 pixels enabled hourly checks with a one-episode retention limit. The test made the next check due after closing the browser. With the publisher’s audio endpoint offline, Enve played and downloaded the saved MP3. The file matched the original, and a byte-range response matched the requested slice. Desktop also verified that a wrong password left the browser session active.

The Docker run at phone width queued a retry after the publisher returned an error. The queue and authorization survived a container restart. A retry succeeded before the next scheduled feed check. Turning off the schedule kept the downloaded MP3, which passed the same byte comparison after a second restart. Integration tests cover account isolation, download permission revocation, conditional requests, retention and preserved playback progress. All 446 tests passed in the clean export.

### Direct OPDS 2 book requests, December 13

Chrome at 1260 and 390 pixels submitted an EPUB and an M4B from a fixture catalog. The desktop search offered separate EPUB and PDF editions of the same title. A separate admin session approved each request. The fixture changed the download link at approval and rejected catalog credentials at the media host. Enve imported both files through Grimmory, and downloads from the catalog matched the originals byte for byte.

Both browser workflows passed in the clean Docker export, which also passed all 445 automated tests. The request database retained the selected edition ID, title, format and search query. Both staging directories were cleared after import.

### Deluge book requests, December 13

Deluge 2.2.0 downloaded a test EPUB from a local tracker and seeder. Submitting the same torrent under a different request preserved the original download path. A second magnet test fetched metadata and completed against the local seeder. The private-torrent magnet fixture did not provide metadata, while that fixture’s torrent-file download completed.

Chrome at 1260 and 390 pixels submitted two different Torznab requests. A separate admin session approved them, and each EPUB downloaded from Enve matched the seed byte for byte. Both widths passed again in the exported Docker image after a relay discarded each successful Deluge submission reply. Enve recovered each request from its download folder, and the relay saw one submission per request. The final build narrowed recovery to an exact directory filter and repeated the phone-width Docker run with a dropped reply. The clean export passed all 431 tests.

### Transmission book requests, December 13

The adapter downloaded the same synthetic torrent through Transmission 4.0.6 and 4.1.5. The two downloads matched the seed, and attempts to submit each torrent under a different request label preserved its original ownership. A local tracker and separate seeder served the files.

Chrome at 1260 and 390 pixels requested different EPUBs from a Torznab fixture and approved them in a separate admin session. The desktop run used Transmission 4.1.5 and the phone-width run used 4.0.6. Both opened the indexed book from request history and downloaded an EPUB matching the seed byte for byte.

The clean export passed 428 tests. Chrome repeated both widths from the Docker image and Transmission 4.1.5 after a relay discarded the successful reply to each submission. Each request recovered the matching labeled torrent and imported one book. All traffic for these checks stayed in the local lab.

### NZBGet book requests, December 13

Chrome at 1260 and 390 pixels sent two distinct EPUB requests through a Newznab fixture. A separate admin account approved each request. NZBGet 26.3 fetched the synthetic articles from a local NNTP server. Grimmory indexed each EPUB and the download opened from Enve’s request history matched the original file byte for byte.

Chromium repeated both widths against the Docker image built from the clean export. A test relay discarded each accepted NZBGet append reply. Enve found the matching job in NZBGet history and imported it. Each request had one matching NZBGet history entry. The clean export passed all 425 tests. No external indexer or Usenet account was used.

### Choosing a release for a pending request, December 13

Chrome at 1260 and 390 pixels used the Enve Docker package to open a reader's pending request, search a second configured indexer and choose the second result. The same request opened the revised EPUB after NZBGet 26.3 downloaded it from the local fixture and Grimmory indexed it. Each release produced one NZBGet history entry, and each Enve download matched the selected EPUB byte for byte. At phone width, a browser test discarded a successful approval response and retried with the same selection.

Fixtures cover administrator and request scoping, candidate expiry, abandoned searches, duplicate releases, reuse of a release from a declined request, continued access for linked readers and replay after a server restart. The clean export passed all 492 Node tests and Docker Compose validation passed.

### Choosing a book file from a completed download, December 13

In the Enve Docker package, Chrome at 1260 pixels chose one of two loose EPUBs from a completed NZBGet 26.3 job. At 390 pixels, Chrome chose an EPUB inside a subfolder of a deflated ZIP. After a container restart, replaying the ZIP selection returned the existing request. Both requests opened the intended edition in Grimmory, whose download matched the selected file byte for byte. Each job appeared once in NZBGet history and its source files remained intact.

Fixtures cover admin permissions, the assigned destination, review after a source change, lost replies, invalid ZIP paths, failed integrity checks, candidate limits, cleanup of private staging and continued support for numbered audiobook assembly. The clean export passed all 495 Node tests and Docker Compose validation passed.

### Cancelling book requests, December 13

Chrome at 390 pixels cancelled a pending request before it reached Transmission. In the Docker package, an administrator at 1260 pixels and the original requester at 390 pixels cancelled active requests. Transmission 4.1.5 reported both matching torrents stopped and left an unrelated torrent active. Files placed in the download folders were unchanged and neither request imported a book. The administrator's cancellation survived an Enve container restart.

NZBGet 26.3 confirmed a per-job pause while another NZB stayed queued. Deluge 2.2.0 paused the selected torrent and left a second torrent running. Adapter fixtures cover qBittorrent, Transmission, Deluge, SABnzbd and NZBGet ownership and pause confirmation. Service fixtures cover shared request permissions, a cancellation during enqueue, restart recovery, direct staging cleanup and the cancellation cutoff once upload starts. The clean export passed all 500 Node tests and Docker Compose validation passed.

### BookDrop review, December 13

Chrome at 1260 and 390 pixels reviewed three synthetic EPUBs per run against the bundled Grimmory backend and a separate MariaDB database. Two filenames matched the series pattern and a third kept its embedded title. The reviewer corrected one title and applied two tags to all three files. Grimmory imported all six, and the catalog returned the expected titles, tags, volume and file reference. API fixtures cover stale source metadata, altered selections, denied folders, conflicting accounts, demo users, invalid edits and partial results. Browser checks also supplied an HTTP 409 during review and confirmed that closing the review reloaded the queue. The clean source export passed 422 tests and repeated both viewport workflows from its Docker image.

### Searchable custom fields, December 13

The clean source export passed 421 tests. Chrome repeated both the custom field and podcast workflows at both widths against the Docker image built from that export. The live server returned the same single matching edition for the iOS and Android smart shelf request formats, with page sizes 50 and 60. These calls used the request shapes from the client source. Neither app was run.

Chrome at 1260 and 390 pixels added two fields on one edition, caught a repeated name and reloaded another session’s edits after a conflict. The catalog returned one book for a partial location match. A saved smart shelf kept the rule across a reload. Changing to an exact match removed that result. Removing the two fields and saving cleared them. Fixtures exercised permission loss, simultaneous updates, hidden editions, Unicode names, ordering and pagination before and after grouping.

### Podcast subscriptions and playback, December 13

Chrome at 1260 and 390 pixels subscribed to a 23-episode test show, paged both ways, searched notes and titles, marked an episode played, filtered unplayed episodes, refreshed and downloaded a 480,488-byte MP3. Seeking, pausing, reloading and resuming restored the saved position. An update from a second session triggered a conflict and **Reload** moved playback to its position. Removing the subscription cleared the list.

A live subscription to [NPR’s Up First](https://feeds.npr.org/510318/podcast.xml) returned 500 episodes. Refresh kept the same count. A request for bytes 0–2047 returned HTTP 206 and 2,048 bytes of MP3 audio. Local tests cover changed enclosure URLs, conditional requests, recovery from a broken feed, revoked permissions and separation between accounts. Native app playback and background downloads were outside this check.

### Kobo setup and renewal, December 13

Three protocol clients exchanged manual reading statuses, including an unopened book and a book with a 72% bookmark. The bookmark survived a status change. A lost response could cause Grimmory to resend the full listing during retry. No physical reader was involved.


- Chrome at 1260 and 390 pixels exercised the local-address warning, USB instructions, private setup line, simulated clipboard success and failure, clearing on protocol change and a cancelled renewal. A wrong password left the browser signed in. A protocol client synced against the isolated service at the original address before and after renewal.
- HTTP and SQLite tests cover two simultaneous renewals, another account, changed permissions, stale values, expired keys and revocation during password confirmation. They verify that the old session is gone, the cover reference and completed sync remain and the renewal response contains only the device ID and expiration. A physical Kobo and an external reverse proxy were not used.

### KOReader discovery, December 13

- Chrome at 1260 and 390 pixels downloaded the plugin from Reader connections. A Lua 5.1 adapter ran the served ZIP against the isolated service using a real directory and simulated KOReader widgets, settings and networking. A nested, renamed EPUB and a comic matched. A PDF with two catalog matches stayed unlinked. No local paths, filenames or book contents were sent, and the plugin requested no downloads.
- The review stopped after the first link and resumed for the second. After restarting Lua, both copies reopened offline. Rescanning skipped linked books. Replacing a local file invalidated it. Fixtures exercise duplicate files, type mismatches, unreadable folders, scan limits, stalled pagination, cancellation, changed versions and revoked access.
- iOS decodes known file fields and Android ignores unknown keys, so the extra `sizeKiB` field is additive. These were source checks. Physical storage, native KOReader menus and mobile devices remain untested.

### Per-highlight sync details and retries, December 13

- On the isolated service, protocol clients downloaded a KEPUB and linked the original EPUB by binary digest. A repaired highlight appeared in the correct chapter. Chrome at 1260 and 390 pixels showed a confirmed Kobo and a KOReader awaiting acknowledgement. Both resend controls worked. A stale edit caused a refresh, a failed request could be retried, and navigation dismissed the dialog during an outstanding request.
- Adding a filename link produced a separate KOReader row. Queuing it left the binary connection unchanged. Removing the filename link removed its queued delivery. A simulated 403 cleared the list and stopped retries. API fixtures also covered unauthorized users, revoked permissions, different delivered copies, lost responses, delayed acknowledgements and replacement confirmation.
- These checks use local protocol clients. An acknowledgement records the reader's report, with no guarantee the highlight has been rendered on physical hardware. Both mobile providers still read the existing book annotation payload.

### Finding a highlight in an EPUB, December 13

- Chrome at 1260 and 390 pixels paged forward and back through a repeated quote, cancelled a selection, then encountered a concurrent note edit. Notebook kept the edit. The second attempt attached the second of two identical passages in different chapters. Readium opened the selected paragraph in The Harbor.
- Service fixtures exercise access loss, changed content, duplicate placements, changed editions, deleted notes, malformed chapters, repeated text, hidden content, inline elements, spacing and composed accents. The KOReader exchange kept the external ID, returned the repaired range and rejected an older offline edit. A Kobo protocol client received the expected KEPUB offsets after sharing was enabled and kept the same ID through a note edit.
- Searches check up to six spine entries and return up to ten candidates per request. Each chapter is limited to 2 MiB and the quote to 4,096 UTF-16 units. Search skips passages without enough unique context. The browser follows up to five pages without matches before asking to continue. Physical readers and native app workflows remain unverified.

### Kobo format preferences and redelivery, December 13

- The isolated service delivered a 29,471-byte EPUB identical to the source. Switching to KEPUB and enabling hyphenation produced a new metadata offer, repeated it for an unacknowledged cursor and stopped after acknowledgement. The downloaded archive contained Kobo spans and hyphenation rules. A byte range matched the full converted file. A range request using the old format link returned a full new copy. The native player download still matched the source, and the replacement appeared for confirmation.
- Two separately paired protocol clients downloaded both a fixed-layout and a reflowable EPUB. The fixed-layout offer kept EPUB3FL and the downloaded bytes matched the original. After a hyphenation change each reader received only the reflowable book again. Acknowledging it on the first reader left the second reader’s offer intact.
- Chrome at 1260 and 390 pixels saved settings, validated the size cutoff, displayed the affected copy count and reopened the saved controls. A conflicting API update triggered a reload. Changing protocols discarded a delayed response. Both mobile providers still use the original file download route. No mobile devices or physical Kobos were used.
- Fixtures cover permission checks, separate device queues, ten-copy pages, failure deferral, fixed-layout books, conversion failure, original downloads, invalid settings, conditional byte ranges and size changes. A failed metadata lookup is eligible again after one minute. A fresh download from a previously offered title uses current preferences. Physical installation, large-catalog throughput and rare firmware behaviors remain unverified.

### Kobo sync troubleshooting, December 13

- Chrome at 1260 and 390 pixels paired two synthetic Kobo clients with the isolated service, filtered by device and outcome, checked a rejected reading update and a successful sync, refreshed the view and switched protocols. Revoking the selected device returned to all readers. Removing both keys left no failures.
- With two identically named keys, a fixture sent 31 invalid updates followed by 31 successful syncs. The recent view contained successes and the failures view retained 30 failures for the correct device. Revocation removed that history. Suggested checks use the HTTP status. The service does not save raw error messages or device request bodies in this log.

### Account listening history, December 13

- Replayed synthetic iOS, Android and browser session payloads against the isolated service. The last 30 days contained 27 sessions, 48,195 active seconds, 22 active days and a five-day streak. The daily, weekday, hour, source and title totals agreed with Hearth. The last seven days matched Listen. Retrying a session preserved totals and the browser kept keyboard focus after a live refresh.
- Chrome at 1260 and 390 pixels exercised the charts, date selection, period navigation, library and source filters, title search, sorting, pagination, title links and both downloads. JSON returned all 27 sessions across two pages. A filtered CSV returned nine iOS sessions.
- A temporary Grimmory account lost access to one library. After signing in again, the session disappeared from history, JSON, the weekly chart and Hearth totals. The test account was removed. No mobile devices were used.
- Fixtures cover same-session retries, independent overlapping sessions, account boundaries, daylight saving transitions including skipped and repeated midnight, fractional offsets, spreadsheet formula escaping and oversized exports. The service uses the reported active duration from the start of each session. It cannot reconstruct pauses within one session.

### Series gaps and requests, December 13

- Isolated Grimmory returned volume numbers in catalog results and series totals only in detail records. A reader with access to one library saw volumes 1 and 3. The administrator also saw volume 4 from a second library. The two editions of volume 3 counted once. Requesting the second library explicitly revealed no hidden editions to the restricted account. The temporary account was removed.
- Chrome at 1260 and 390 pixels checked series search, the gap filter, format and library changes, links to editions, keyboard focus after returning to results and a fractional volume edit. The exported Docker image passed both layouts and the restricted account check. With simulated providers, **Find in requests** populated both search forms, selected the audiobook destination and waited for a click to search. No request was submitted. No live indexer or downloader was used.
- Fixtures cover missing or conflicting totals, zero, fractional and unnumbered books, repeated editions across pages, stale results, request cancellation, a 1,200-edition series and the 5,000-edition limit. Replayed the mobile library query for 200 entries and checked the existing `seriesIndex` mapping in both clients. No mobile devices were used.
- The list and detail endpoints operate on the caller’s visible records. Neither can identify a missing translation, distinguish unrelated series with identical names or verify a publisher's stated total. Very large series and untrusted totals use internal gaps only.

### KOReader download recovery, December 13

- The served plugin ZIP ran against the isolated service with a Lua 5.1 adapter for KOReader widgets, settings, HTTP and file checks. A two-book queue saved the first EPUB and persisted the second. A fresh Lua session waited for confirmation, downloaded only the remaining edition and verified its binary link. Another restart found both EPUBs on disk and an empty queue.
- Fixtures cover switching keys and servers, the selected PDF in a multi-format record, replacing or discarding unfinished work, denied requests, stale versions, a leftover partial file and refusing to overwrite an existing book. Recovery restarts the interrupted file from the beginning. Hardware power loss and native KOReader storage are unverified.

### Catalog export, December 13

Chrome at 1260 and 390 pixels downloaded all 103 matching EPUB fixture records as CSV in title order, then downloaded two books selected on separate pages as JSON with only the visible columns and the reader’s data. The browser required another preview after a selected book’s rating changed. The download preserved the exact Readium chapter locator, completion date and recorded session.

The same run exported from an individual library, private collection and smart shelf. A second account assigned to the same library could export its books and received none of the first account’s private collection membership, ratings, positions, finish dates or sessions. Fixtures also cover filesystem path omission, spreadsheet formula escaping, denied scope, invalid columns, stale exports, the 5,000-row limit and cancelling a request. The clean source export passed all 458 Node tests, Docker Compose validation passed, and both browser widths were repeated from its Docker image.

### Reading data import, December 13

Desktop Chrome at 1260 pixels and a 390-pixel viewport imported a real Enve JSON export into a separate Grimmory library. The EPUB matched by ISBN, the M4B required a manual title-and-author match, and the unmatched title stayed out of the import. The preview left the destination unchanged. The selected EPUB status, rating, original completion date and reading session reached the new record. The M4B session attached to its new audio file ID and the existing destination rating was preserved.

The preview expired when destination metadata changed. A repeated import added no duplicates, and an edit made after import survived undo while the unchanged imported values were removed. The automated checks cover conflicting matches, account scope, revoked access, format mismatches, and apply and undo retries. The clean source export passed 461 Node tests, Docker Compose validation passed, and both widths worked in the packaged build. The completed import was still available for undo after a Docker restart.

### Resume position migration, December 13

The browser exported a real EPUB with an embedded media overlay and an M4B from one Grimmory library, then applied the export to records with different file IDs in another library. The byte-identical copies kept the full Readium locator, independent narration timestamp and fragment, and audiobook position at 1,234 milliseconds. A changed EPUB still matched by ISBN, but the import skipped its text and narration positions while restoring the matching audiobook. Undo removed the imported positions that had stayed unchanged and preserved a destination text position saved later.

Chrome exercised fingerprint export, review, apply and undo at 1260 and 390 pixels in the Docker package. The completed import was still available for undo after a Docker restart. Unit tests also checked reordered audio tracks, partial and truncated streams, and undo of narration without changing a newer text locator. The clean source export passed all 463 tests and Docker Compose validation passed.

### Highlight and bookmark migration, December 13

The packaged browser exported highlights and text or audio bookmarks between two Grimmory libraries at desktop and phone widths. A matching EPUB kept its exact locator, note, color, star and original creation date, and the audiobook bookmark kept its global timestamp. A changed EPUB kept its quote and note in Notebook while the text bookmark was skipped. The phone-width run reattached that quote to a verified passage from Notebook.

The export excluded Trash and could include marks and file fingerprints independently of reading progress. Repeating an import added no duplicates. Undo removed the unchanged imported bookmarks and preserved a later note edit or reattachment, including a run reopened after a Docker restart. The clean source export passed all 467 Node tests and Docker Compose validation passed.

### Collection migration, December 13

The Docker package exported collection context from one Grimmory library and mapped two source collections to one owned private collection in another library. The desktop browser added two books once each, preserved two existing members and undid the two additions after a Docker restart. At 390 pixels, an unselected book stayed out of the collection, and undo preserved a collection whose members had been changed and then restored through Enve. The server rejected a public collection as a destination even when its ID was submitted directly.

Fixtures cover a response lost after Grimmory added the books, a request that failed before the write and a response lost while undoing. Additions without a confirmed response and matching membership readback stay unverified and are not removed by undo. The clean source export passed all 471 Node tests and Docker Compose validation passed.

### Shared metadata import, December 13

Chrome exercised the exported Docker package at 1260 and 390 pixels against two scanned Grimmory libraries. The desktop run matched one book by ISBN and explicitly chose a title-and-author suggestion for the second. The preview left the destination unchanged. Fill added missing tags, a series name and an age rating of zero, and preserved the populated publisher and locked genre. The completed report was still available after a Docker restart.

At phone width, a publisher edit between preview and apply caused the overwrite to be rejected. A fresh review required separate confirmation and wrote the new publisher while keeping the locked genre. SQLite fixtures exercised denied and revoked access, stale reviews, a lost response, recovery without resending a write, and unfinished editions with and without later edits. The clean source export passed all 476 Node tests and Docker Compose validation passed. Readback verifies catalog fields. Media and sidecar writeback were outside this check.

### Audiobookshelf backup migration, December 13

An isolated Audiobookshelf 2.39.0 server created and downloaded a real backup after a media scan, listening session, bookmark, progress update and collection assignment. Enve's Docker package imported the backup at 1260 and 390 pixels. The first destination used the same M4B and recovered 3,250 ms of resume position, the 2,500 ms bookmark, the original finish date and session, and the mapped collection membership. Undo removed the private changes after a Docker restart. The phone-width run used a differently encoded M4B with the same title and duration and a different byte count. It skipped resume and the bookmark while importing the reviewed session, finish date and collection. The separate metadata flow saved the publisher, genre and tag.

Fixtures verify account and library selection, excluded source tracks, reordered destination track sizes, malformed backups, administrator access, conversion without private data and deletion of staged files. A metadata-only conversion omitted progress, sessions and bookmarks. The clean source export passed all 480 Node tests and Docker Compose validation passed.

### Live Audiobookshelf migration, December 13

The isolated Audiobookshelf 2.39.0 source served its API below a path prefix. A library-scoped user key listed the one permitted book library and was denied the other by ID. The returned review data included the chosen account’s private bookmark and session, and omitted the operator’s bookmark. Metadata-only conversion omitted the private endpoints.

The packaged browser loaded the library and previewed live imports at 1260 and 390 pixels. The same audio file recovered the position and bookmark. A differently encoded destination preserved the history and skipped resume and the bookmark. A source collection and playlist mapping to one private destination added the book once. Undo worked after a Docker restart and shared metadata imported through its own review. The test checked that the key was cleared from the form and absent from Web Storage. The backup source also worked through the updated picker. The clean source export passed all 484 Node tests and Docker Compose validation passed.

### Cover art migration, December 13

The packaged desktop browser compared an audiobook cover from live Audiobookshelf 2.39.0 with the destination cover. Fill kept the existing image. A destination edit after review forced another preview and another overwrite confirmation. The accepted upload changed the Grimmory audiobook cover and left the separate book cover untouched. The cover request with the audiobook preference returned the saved audio image, and the completed report survived a Docker restart.

At 390 pixels, the browser exported a JSON catalog with a book cover and used that download in the shared metadata importer. A locked destination stayed in place, and after unlocking, fill applied the cover to the empty slot. Fixtures exercise cover-only permission checks, malformed image rejection, stale review and readback after a lost response. The clean source export passed all 486 Node tests and Docker Compose validation passed.

### Audiobookshelf backup covers, December 13

Audiobookshelf 2.39.0 created a real archive with two cataloged audiobooks and one cover saved in its metadata directory. Chrome in the Enve Docker package converted the backup at 1260 and 390 pixels. The desktop review reported the book without art and compared archived art with the destination. Replacement worked and the report survived a container restart. At phone width, the title filter selected one record, a locked cover stayed in place, and Fill added the image after unlocking.

Fixtures check filename-to-item matching for Linux and Windows source paths, ebook and audiobook slots, Unicode title filtering, duplicate archive entries, unreferenced images and removal of staged data. Ordinary backup conversion still omits covers by default. The clean source export passed all 487 Node tests and Docker Compose validation passed.

### Browser audiobook compatibility, December 13

Chrome on the packaged service opened a two-part Grimmory audiobook at 1260 and 390 pixels. Chrome rejected the 12-minute ALAC part and the web player prepared a seekable MP3. The desktop test paused during preparation, advanced the position by 30 seconds and confirmed the new track opened at that timestamp while paused. The narrow browser resumed from the saved timestamp and paused on request. Both tests sought between the original MP3 track and the compatible track, kept the selected playback speed and saved their positions against the original manifest. The prepared file and saved position survived a container restart. The first preparation took about five seconds in this lab.

HTTP fixtures cover shared preparation, the busy response, stream-only access, access revocation, replaced manifests, byte ranges and original media responses. Cache fixtures cover cold-file eviction, restart cleanup and removal after polling stops. The clean source export passed all 489 Node tests and Docker Compose validation passed.

### Table view and bulk metadata, December 13

- Chrome at 1260 and 390 pixels exercised sorting, columns, edition selection, preview and apply. A second session changed a tag during review. The first session had to review again. Clearing values required confirmation and canceling preserved them. A separate 60-row browser fixture checked selection across three pages, the 50-edition limit, paging back and clearing.
- The isolated Grimmory service accepted edits to all 11 supported fields on two synthetic PDFs. Readback confirmed the changes and preserved titles and page counts. A temporary account with bulk editing access skipped a locked field, changed an unlocked edition and could not edit across its library boundary. Revoking the permission stopped further edits. The test restored the fixture and removed the account.
- Tests exercise partial results, stale previews, overlapping edits, permission checks and the API routes. Replaying the mobile library request for 200 records in ascending order returned all eight records in the test library. The exported Docker image passed the browser, metadata and account checks. No phones or e-readers were used.
- Enve serializes overlapping writes in one process. An external writer can still change a record between the last check and the Grimmory write. A batch can succeed for only some editions. File writeback was outside this check.

### Range and exclusion filters, December 13

- Chrome at 1260 and 390 pixels used an author, a genre exclusion and file-size limits together. Both layouts rejected reversed years, returned focus after removing a filter, canceled an edit and saved the same shelf with only ranges and then only exclusions. Reloading the range-only shelf returned all three matching PDFs. A late picker event that cleared typed values was corrected and retested.
- Against isolated Grimmory, the Enve API and Kobo and KOReader protocol clients saw the same two EPUBs, then the second, the first and both again as a single shelf changed. Automated tests cover a smart shelf edit during catalog paging and a second edit during a Kobo membership update. The following sync reconciles the interrupted change. A manually added Kobo title stays in place.
- A three-edition group narrowed to one EPUB before grouping. Replaying the iOS smart shelf request shape with `q`, pagination and an empty sort array returned that EPUB. An unfiltered Android-style library request for 200 records returned all three editions. The Docker build passed both browser layouts and both protocol clients. No mobile apps or physical readers were run.

### Catalog editions, December 13

- With isolated Grimmory and MariaDB, Chrome at 1260 and 390 pixels grouped two EPUBs and an M4B, compared them, changed the main edition, switched by format, saved a custom name and original publication year and restored reading at 67% and listening at 37% after a reload. A concurrent change caused a conflict and refreshed the list before removal. A JPEG cover and the missing-cover fallback were checked separately.
- Discover, collection and smart shelf searches each returned one card for the matching editions. An audiobook-only filter returned the recording. A standard 200-item catalog request still returned three separate records. The edition group did not change file IDs. The iOS and Android providers continue to request ungrouped pages. No apps or physical devices were run.
- A Kobo protocol client synced a smart shelf whose browser view showed one card. The Kobo tag contained both EPUB IDs, and both files downloaded separately. The OPDS feed included those two EPUBs and the M4B. The packaged Docker image also passed both Chrome layouts. No physical reader was used.
- Chrome at both widths opened an isolated group with a nonexistent main ID. Canceling preserved the group. Confirming the repair after a fresh Grimmory 404 unlinked the missing ID and restored editing for the surviving edition. Tests also checked denied access, upstream failure, changed membership and records that reappeared before confirmation.
- Fixtures cover groups spanning pages, multiple accounts, restricted access, group joins and separation, the ten-edition limit, stale writes, custom labels, independent progress, distinct completed works and per-edition goal credit. Real-world large catalogs, duplicate merging and installing multiple editions on physical readers still need validation.

### Kobo pairing and audiobook chapters, December 13

- Chrome at 1260 and 390 pixels renamed a paired Kobo, checked the last sync and synced again through the unchanged URL against isolated Grimmory. SQLite tests reopened the database and checked cover isolation and removal on revocation. The sync client used the protocol directly. No physical Kobo was used.
- Both widths validated chapter starts, saved a new chapter, resolved a concurrent save, played the edited list and restored the original. FFprobe read the second chapter of the exported M4B at 45.125 seconds. The single-file fixture was 219 bytes larger than the size in Grimmory’s KiB-based catalog.
- A browser playback checkpoint and a later update counted one 21-second interval. Skipping forward 30 seconds and listening for two more seconds recorded a separate two-second interval. Server tests also checked permissions, changed tracks, stale edits and preservation of a saved position in a two-track edition.
- The iOS and Android manifest and playback contracts were checked in source. No mobile client was built or run.

### Discover, Kobo and KOReader browsing, December 13

- Chrome at 1260 and 390 pixels combined an author, a series containing a comma, a tag and a genre. Both layouts saved a private shelf, cancelled a filter change, then updated the shelf in place. KOReader returned the new membership. An isolated Kobo protocol client received two titles, then one after the genre changed. Clearing the selection restored the original Kobo shelf.
- Lua 5.1 ran all five plugin scripts with simulated KOReader widgets. The packaged batch picker downloaded two actual EPUBs over HTTP through a test adapter, verified their binary links, recognized the saved copies and fetched a JPEG thumbnail. Other tests cover page turns, missing covers, image disposal, cancellation, a lost connection and retry. They do not verify physical controls, display refresh or KOReader firmware.
- The iOS and Android catalog requests use pagination and addedAt sorting. Their existing request and response shapes are unchanged. No app builds or mobile device runs were performed for this change.

### Notebook highlights, December 13

- In Chrome at 1260 and 390 pixels, a synthetic Kobo note and two API highlights appeared in Notebook. Search narrowed the JSON download to one matching passage. Filtering by Kobo, editing the note and opening it in Readium landed on paragraph 32 of a chapter with repeated text. Reading progress stayed unchanged. A conflicting edit from a second session preserved the browser draft and the newer server note. Reopening the dialog allowed the updated note to be edited. Bulk trash and restore recovered all three highlights.
- Fixtures check account and edition visibility, revoked access, atomic batch changes, CSV escaping, Markdown and JSON exports. A Kobo protocol client acknowledged deletion before restoration and received the original ID again with sharing disabled. A stale device delete could not remove the restored highlight.
- Discovery advertises `annotation-hub-v1`. Requests support 100 highlights per page and 500 IDs per change. Cross-book search checks up to 2,500 annotated books in batches of 50. Exports are limited to 10,000 results and 16 MiB. Narrow an oversized request with `bookId` or other filters as appropriate.

### Kobo replacement checks, December 13

- With a simulated prior delivery in the lab database, a complete KEPUB download from Grimmory paused state and mark requests. Chrome at 1260 and 390 pixels displayed the correct title, format and device, required an explicit check and confirmation, then verified state and mark requests resumed. At desktop width another transfer invalidated the open form. Switching protocols cleared the panel.
- Fixtures cover two devices, identical retries, changed file IDs, loss of shelf access, key revocation and stale updates. Sync pages preserved book entitlements and unrelated changes while suppressing the affected reading state. Physical installation, store coexistence and firmware retries still need hardware verification.

### Optional Kobo Store sync, December 13

- The isolated Grimmory service and Chrome at 1260 and 390 pixels exercised two Kobo keys. Enabling one left the other off. With an injected Store fixture, sync returned a purchase and a subscription change. The panel showed two items, reported an outage on the next sync and cleared the status when disabled. Switching to OPDS hid the controls.
- HTTP fixtures verify independent, device-scoped cursors across multiple local and Store pages, retry after an outage, stalled and cyclic responses, opt-out during a request, revoked keys and filtering of forwarded headers. The service retains the latest 16 cursor pairs per key. A Store page is limited to 8 MiB with an eight-second timeout. The fixture also checks UUID metadata, covers, reading state and annotation requests separately from Enve numeric IDs.
- Live Kobo account authorization, refresh, DRM downloads, actual purchased and Kobo Plus titles, and firmware-specific routes remain unverified. No personal account or physical device was used.

### Kobo progress and status, December 13

- In Chrome at 1260 and 390 pixels, the account controls rejected equal thresholds, saved 4.5% and 95%, disabled the appropriate fields, detected a conflicting API change and restored the defaults. Switching to OPDS cleared the controls.
- With a delivered KEPUB and the isolated Grimmory backend, a 100% Kobo position left the Enve bookmark and status unchanged while both controls were off. With automatic status on and sharing off, Grimmory stored a 47% bookmark while Enve kept a separate position. After sharing resumed, 95% restored the matching Readium chapter and marked the book Read at the configured threshold.
- Fixtures cover older and duplicate updates, newer manual statuses, hidden upstream status changes, year-of-finish accounting, permission checks and delivery of a pending Enve position after sharing resumes.

### KOReader and Readium, December 13

- With an isolated Grimmory server and a synthetic EPUB, Chrome opened the paragraph requested through KOSync at both 1260 and 390 pixels. Page turns produced new text positions that KOReader could retrieve. Replaying the previous upload or echoing the returned position left the Readium locator unchanged.
- A protocol client downloaded a converted KEPUB. Kobo span `kobo.38.1` reached KOReader as paragraph 37 in the second chapter. A subsequent KOReader update to paragraph 44 reached Kobo as `kobo.45.1`.
- In both browser layouts, the link dialog showed the last upload, linked a second matching method, handled cancellation and removed just the selected link without changing the saved passage.
- Fixtures cover PDF pages, Unicode offsets, repeated text, malformed chapters, permission loss, separate device keys, outdated conditional writes, resets and unlinking during a write. These checks do not exercise physical firmware or prove a device accepted the offered position.

### KOReader catalog and history, December 13

- The exported service passed all 354 tests. Its Docker image repeated the browser and plugin checks against the isolated backend. All six Lua files in the downloaded archive matched their sources.

- Chrome at 1260 and 390 pixels created a catalog key, downloaded the plugin and paged forward and back through eight sessions. The protocol client downloaded a synthetic EPUB from Grimmory, verified the binary digest, linked it, replayed page events and confirmed revocation.
- Lua 5.1 ran all three `test/koreader-*.lua` scripts with simulated KOReader modules. A separate adapter ran the downloaded plugin against SQLite and the live HTTP service. It searched the catalog, read book details, sent two page records and sent zero on retry.
- Server fixtures cover midnight, overlapping intervals, late records, duration corrections, separate keys, access loss, revocation, stale editions and rollback of malformed batches. Lua fixtures cover partial transfers, failed links, pagination and offline copies. Native KOReader menus, wireless transitions and device storage remain unverified.

### KOReader plugin, December 13

- Chrome at 1260 and 390 pixels exercised opt-in, cancellation, plugin download, filtered Notebook entries, note edits, acknowledgements and disabling sync. A narrow layout initially moved from paragraph 29 to paragraph 32 after the loading message disappeared. Collapsing the message before pagination fixed the jump. Both targets then opened correctly at both widths.
- Lua 5.1 ran `test/koreader-plugin.lua` with simulated KOReader modules. The downloaded plugin also ran against the isolated service through a test HTTP adapter. It sent a highlight, received two marks, applied an Enve note edit, sent a local edit and moved the highlight to Trash. KOReader’s actual user interface, network stack, rendering engine and device storage remain untested.
- Server fixtures cover inline ranges, repeated text, unplaced notes, independent acknowledgements, pagination, restoration, permanent deletion, conflicts, interrupted uploads, permission changes and key revocation. Optional KOReader document metadata is accepted and discarded.

### Catalog, reading and playback

- The source export passed the Node test suite and Compose validation. The Docker image built from that export and served the discovery route, PDF.js worker and reader assets.
- Chromium at desktop and phone widths exercised goal conflict handling, private journal entries, dated Book Club imports, audiobook chapters and settings, PDF and CBX page restoration, PDF bookmarking, and a narrated EPUB with independently saved SMIL progress. The test used synthetic books.
- Chromium exported an audiobook with two synthetic MP3 tracks from the container at desktop and phone widths. FFprobe confirmed AAC audio and two chapters in the downloaded M4B. Downloading again returned 404.
- Chromium saved and disabled BookDrop schedules through Grimmory at desktop and phone widths. A manual scan completed and appeared in task history. The lab restored its original schedule after the check.
- The isolated Grimmory service handled authenticated OPDS acquisition, KOReader binary document linking and percent sync, Kobo initialization, paging and newer progress writes, and a one-file BookDrop import. The device requests came from a protocol harness.
- In Chromium at 1260 pixels, selecting a personal collection and smart shelf sent five eligible EPUBs and only those two shelf names through the Kobo protocol. Clearing the choices at 390 pixels restored the original Kobo shelf. Fixtures cover shared titles, manually added books, stale settings, foreign shelves, multiple pages and recovery after a lost response.
- At both widths the history panel showed a successful sync, a deliberately rejected position write and the subsequent recovery. Switching protocols cleared the displayed history. The HTTP suite checks permission loss, key revocation and the 30-request limit. Shelf fixtures check that each key acknowledges its own updates and receives missed additions and removals again.
- A protocol client imported a highlight, attached note and dogear from a delivered KEPUB. The browser opened the correct repeated passage at 1260 and 390 pixels. An edit and a new browser highlight reached the device. An unacknowledged edit stayed pending until the client returned its ETag. Deleting a bookmark from the device and annotations in Enve cleared both copies. HTTP fixtures exercise two devices, stale retries, foreign access, replacement editions and atomic rollback on invalid passage data.
- Kobo mark requests use `api/v3/content/{id}/annotations` and `api/v3/content/checkforchanges` relative to the paired device endpoint. Limits include 250 incoming operations, 2,000 marks per edition, 100 chapters and 24 MiB of verified chapter text per exchange. Incoming changes require valid KEPUB locations. Check incompatible firmware or unplaced highlights separately.
- The isolated server accepted separate Kobo open and close requests, counted 56 seconds of reading with a six-point progress change once, and kept a newer five-star rating after replaying an older four-star event. The test book uses EPUB 3 navigation. Grimmory logged a missing legacy table of contents and used its local initialization fallback when the store endpoint was unavailable.
- With the isolated Grimmory service and kepubify, a full EPUB download produced a KEPUB with native spans. A newer Enve locator returned a Kobo bookmark pointing to a span in that delivered file. A newer Kobo state restored the chapter and its approximate progression in Enve. HTTP fixtures cover simultaneous state reads, partial downloads, separate paired devices, stale edits and replaced editions.
- In a converted book with repeated prose, a Kobo protocol request named the second span of paragraph 32 and supplied a conflicting 22% chapter position. Chromium at 390 and 1260 pixels opened the requested paragraph and preserved the incoming timestamp. A desktop page turn saved a quote from paragraph 40 and Kobo received the matching span. A separate Enve quote mapped to the first span of paragraph 18 through library sync. The next request presented the returned sync token and received no repeated position.
- HTTP fixtures for the upstream OIDC exchange covered browser and native SSO session issuance, replay rejection, browser binding and the exact native return URI. Testing the Grimmory exchange with a deployed provider remains outstanding.
- Desktop and narrow Chromium created and edited a watched library, set its naming pattern, uploaded a Unicode-named PDF, compared the stored bytes, rejected a repeat upload and found the indexed book. Browser edits to authors, genres and tags persisted in Grimmory. Adding and clearing a tag changed filtered catalog results.
- Desktop and narrow Chromium created accounts, assigned a library, changed upload permission, reset a local password and signed out the affected sessions. A regular reader changed their own password. Removing the synthetic account revoked its Enve sessions and Grimmory login.
- Desktop and narrow Chromium saved provider language and title provider order, and replaced and cleared a synthetic credential. The provider API exposed only its presence. The lab restored the original settings.
- At 1240 and 390 pixels, Chromium changed a library's title priority, disabled that field for refresh, set replacement and review options, checked that another library kept its policy, and restored inheritance.
- Chromium registered and tested a loopback plugin that required an authorization header, loaded a full candidate, and saved only its author through Grimmory. It sent a book request directly at desktop width and sent another only after admin approval at phone width. Repeating each submission returned its original record. The fixture and unit tests exercise the plugin contract with synthetic data.
- Chromium started library and single-book metadata refreshes. The library fixture was empty. The book fixture ran with provider priorities cleared. Two proposals seeded in the lab database exercised applying a single selected field and dismissing a match. A separate metadata edit wrote a Grimmory sidecar with the new author and left the EPUB bytes intact.
- The source export passed all 236 tests and built a container that served feature discovery, the plugin and metadata modules and both reader assets. A comparison of first-party exported files against the two historical baselines found the common AGPL license text as the only exact file match.
- Chromium at 1240 and 390 pixels submitted a Torznab EPUB request and a Newznab M4B request. A separate admin session approved both. Local HTTP fixtures emulated the qBittorrent and SABnzbd APIs, and Grimmory copied both completed files to the configured library and indexed them. An account with access to the target library opened both book pages from request history and downloaded files matching the originals byte for byte.
- Both acquisition workflows also passed in an image built from the exported source, with the completed download folders and configuration mounted read-only. Acquisition tests cover request isolation and deduplication, ambiguous downloader replies, upload interruption and retry, explicit catalog rechecks, and path confinement. Real external indexers and download clients remain outside the test lab.
- A phone-width browser requested a synthetic audiobook and a desktop admin approved it. The SABnzbd fixture completed three numbered MP3 files across two disc folders. Enve produced one AAC M4B, and Grimmory indexed it under the album title. FFprobe confirmed the three named chapters started at 0, 1 and 3 seconds. The request opened the indexed book at phone width, the three source tracks remained intact, and Enve removed its assembly files. The image built from the exported source also assembled the three tracks with the container's FFmpeg.
- The Hearth gallery was recaptured in Chromium at 1440 and 390 pixels with a sample library and saved reading and listening positions. The desktop gallery shows both dark and parchment themes.
- Desktop and narrow Chromium configured a local SMTP provider, saved a recipient and queued an EPUB. A loopback SMTP test sink received the exact attachment. A repeat delivery was rejected.
- Desktop and narrow Chromium refreshed Up next and the annual goal after another session changed them. The active reader stayed open. HTTP tests cover account isolation, session revocation and stream limits.
- Chromium retained a PDF page after an interrupted save and restored it after restarting the browser context. A newer server write superseded a pending local page. A listening position and one activity session replayed after an interrupted save.
- Desktop and narrow Chromium created and renamed a private collection, added a book, browsed filtered results within the collection, removed the book and deleted the synthetic collection.
- Chromium moved between real SMIL passages and restarted one while paused. Reading progress stayed independent. The audiobook replay control rewound within the current chapter.

Kobo passage matching has been exercised with a synthetic left-to-right EPUB and a protocol client. Physical firmware, replacement confirmation, large sync backlogs and simultaneous direct Grimmory edits still need validation. KOReader passage mapping still needs physical reader tests across different EPUB layouts and engine versions. Production identity provider setup, full mobile app regression and automatic migration from the earlier server database are separate checks.

## Audiobook track order, December 14

Chrome at 1,320 and 390 pixels in dark and parchment themes showed Northbound, Crossing and Arrival in that order in BookDrop. Each run imported one book with the same chapter order in its playback manifest. The source was three generated MP3 tones with a shared album and track tags. No phone or live collection was used.

Folder scans and BookDrop tests compare original audio bytes, exercise missing tracks, disc totals, temporary downloads and recovery across restarts. Request tests use real MP3 tags and a test assembler to check input order, retry and rejection before encoding.

A separate run sent Northbound, Crossing and Arrival through the request importer and the production FFmpeg assembler. FFprobe reported those three chapter titles in order in the resulting M4B. Decoding one second inside each chapter gave 199, 319 and 440 positive zero crossings for source tones of 200, 320 and 440 Hz. This checked the audio sequence as well as the labels.

## Series and contributor label migration, December 14

Two standalone test servers used different numeric IDs for the same CBZ and PDF. A JSON catalog export carried a series group and separate credits for a penciller and a colorist. The destination matched those assignments by edition and role. Changing one book after review rejected the whole batch. Applying a new review twice returned the same result. Tests also covered fill, replace confirmation, missing roles, malformed labels, bulk editor permissions and library access revoked between preview and download.

Chrome exported an EPUB series label to JSON, then imported that download after removing the label in a temporary library. The review and restored series membership passed at widths of 1,320 and 390 pixels in dark and parchment themes. The fixtures used synthetic books.

## Audiobookshelf supplementary ebooks, December 14

An isolated Audiobookshelf HTTP fixture listed one title with an MP3, an EPUB and a supplementary PDF. Chrome at 1,320 and 390 pixels in both themes selected only the primary editions with the normal page action. After clearing the selection, **Supplements only** selected the PDF across pages. Filtering the report showed one supplement, and its downloaded JSON counted one title, three editions and no omitted files. Copying the selection produced one PDF in the destination.

Integration tests compared original and downloaded bytes for two PDF supplements and the parent EPUB. They checked stale and missing selections, switching the primary file, source path handling, exclusion of unsupported files, preserved primary history references and saved selection recovery. A live Audiobookshelf server and personal library were not used.

## Audiobookshelf directories and search, December 14

An isolated standalone Enve server with generated PDF and MP3 editions served aioaudiobookshelf 0.2.2 over HTTP. The client loaded authors and narrators, an author’s books grouped by series, two pages of series, an expanded item and series progress. No upstream library was connected.

HTTP tests cover disambiguated people and series, decimal volume numbers, search by label, genre and tag, natural narrator sorting, playback credits, inaccessible libraries and two users with different completion states. A search for an eleven-volume series returned the first ten volumes plus an unrelated matching title. The full directory returned all eleven. These checks cover the compatibility API, without device or production-library testing.

## Audiobookshelf listening history and annual statistics, December 14

Against a temporary standalone server, aioaudiobookshelf 0.2.2 opened and closed three sessions on a generated two-track MP3. The client retrieved two pages with two entries and one entry. Successive offsets were 0 to 1.125 seconds, 1.125 to 3.75 and 3.75 to 7.5. The statistics request reported three seconds listened, independent of playback position.

HTTP tests checked duplicate offline submissions, zero-time activity, non-listening activity, item filters, stable IDs after restart, grant revocation and separate accounts. An imported session survived a repeated apply once and disappeared from both views after undo. The annual report separated December and January, counted completed playback, excluded generic audiobook genres and kept titles without covers out of the artwork lists. These checks used generated media and isolated accounts.

## Audiobookshelf personalized shelves, December 14

With the adapter enabled, aioaudiobookshelf 0.2.2 parsed all nine shelves in one response from a temporary standalone library of seven generated MP3 and PDF titles. The items-in-progress request returned both the active PDF and audiobook with update timestamps.

Local integration tests exercised private shelves, series visibility across restart, revoked or absent access, zero and unchanged playback positions, restoration by a native playback write, and independent next volumes for ebook and audio editions. The EPUB test checked that the exported percentage contains no location, that incompatible writes leave the Readium locator intact and that a native reset removes the entry. These were HTTP checks without mobile devices.

## Audiobookshelf HLS playback, December 14

An isolated server and aioaudiobookshelf 0.2.2 negotiated converted sessions with generated MP3, FLAC, M4A, Opus, raw AAC and M4B sources. FFmpeg decoded the HTTP playlist, sought to 31 seconds and played through the end. Two-track fixtures used different tones so each side of the transition could be checked. M4B used one 52-second file. Each test synced at 36.125 seconds, closed and reopened in direct mode at that position.

Tests inspect MPEG-TS packet timestamps and AAC sample counts across boundaries, request the last segment first, compare concurrent and partial reads and verify denial after session closure or library revocation. Two 26-second raw AAC tracks initially measured 54.846 seconds by bitrate estimate. Packet timing measured 52.060 seconds and the stream decoded to 52.053 seconds. These tests did not cover long recordings over a network mount or physical players.

An additional two-hour 8 kHz MP3 was staged on local disk. Requesting the final segment first succeeded, then FFmpeg sought to 1:59:30 and decoded 30.059 seconds to the end. A short decode lead-in restored the tone across the MP3 seek boundary. The test suite also checks the first second after a segment boundary on low-rate MP3.

## Administrative activity, December 14

The standalone HTTP tests cover password and Audiobookshelf sign-ins, denied library changes, account edits, administrator-only access, anonymous failures, stable paging during concurrent additions and persistence across restart. Catalog reads, metadata edits on individual books, shelves and searches produced no activity entries. A separate SQLite check seeded 20,000 rows, aged an entry and removed an actor to exercise both retention limits and deleted-account handling.

Local Chrome passed at 1320 and 390 pixels in both dark and parchment themes. Checked older and newer pages, failed sign-in filtering, no matches, refresh, clearing on tab change and horizontal fit. A run of 2,010 denied requests retained the previous successful change and the newest 2,000 failures. Duplicate library creation returned 409 and appeared as a failure. All 1,000 tests passed in both the working tree and a clean export. The reader build, Compose validation and whitespace checks passed. No physical devices or production identity providers were involved.

## Private club list recovery, December 14

A household migration test closed an imported list, disconnected the source and restarted the destination. The original host needed a new review and the exact visible edition before creating a private replacement. Other administrators could neither see nor restore the list. Tests covered changed catalog hashes, expiry, duplicate recovery, permanent discard, reimport from the original file and upcoming versus elapsed meetings. The rollback interruption test also checks that a failed grant removal leaves no recovery entry.

Local Chrome at 1320 and 390 pixels in dark and parchment themes exercised 11 private lists across two pages. Checked a disabled Restore button while books were hidden, cancelling discard, removing the last entry on page two, refreshing after restoring a transferred copy and opening the recovered club. These checks used isolated fixtures. Recovery checks catalog hashes and visibility. The transfer restore workflow separately verifies the media files.

## Incomplete audiobook imports, December 14

A private copy of the 46 MiB LibriVox Alice recording was cut to 20,480,000 bytes before the first folder scan. The scan reported one incomplete file and exposed no book. Restoring the full recording and rescanning added one edition with four chapters and a 6,057,529 ms manifest. The source recording stayed untouched.

Generated audio tests covered truncation in M4B, WAV, RF64, FLAC, Ogg Vorbis, Opus, raw ADTS AAC and MPEG Layer III files. Checks include complete MP3 frame boundaries with a declared Info or Xing byte count, tagged trailers, streamed files without known lengths, extended MP4 box sizes and cancellation. First scans, BookDrop, single uploads and combined uploads rejected incomplete fixtures. The recovered books served the original bytes in order.

Chrome at 1320 and 390 pixels in dark and parchment themes rejected a partial M4B, identified an incomplete second track in a combined upload, discarded the saved upload and accepted complete replacements as one book. These checks cannot establish that an entire final track is missing without a reference, or that a stream without a declared length was cut exactly between frames.

## Audiobook playlists, December 14

Folder scans and BookDrop used FFmpeg recordings with reversed numeric filenames, conflicting tag order, multiple discs, M4B tracks and Unicode filenames. Checks compared served bytes with the source tracks and verified stable book IDs on rescan. Invalid or incomplete playlists held new books. An existing edition remained playable after its playlist started referring to a missing track. Changing the BookDrop playlist between preview and import returned 409 and a fresh scan picked up the replacement order.

A ten-second constant-bitrate MP3 without a Xing header was cut at a packet boundary. The declared ten-second playlist duration blocked import. A corrected 5.4-second declaration allowed the recording, and reverting to ten seconds produced a scan issue even on the cached edition.

Chrome at 1320 and 390 pixels in dark and parchment themes exercised missing entries, manual order changes, an incorrect duration, reopening an unfinished upload with the same local files, discard and a successful mixed-format disc-folder upload. The final manifest listed M4B before MP3 as requested by the playlist. Browser verification used temporary files and isolated standalone servers.

## Offline Audiobookshelf metadata, December 14

The checkout and clean export each passed 1,033 tests. The reader build, Compose configuration and whitespace checks passed. Chrome at 1320 and 390 pixels in dark and parchment themes exercised Audiobookshelf JSON and Calibre OPF imports on temporary standalone servers. The JSON picker rejected malformed input before sending a request. Folder import excluded unrelated files, paths and chapters. Fields started unchecked and selected values survived apply.

An EPUB and an FFmpeg MP3 with the same title and author produced two candidates. Selecting the audiobook set its narrator and ASIN without changing the ebook narrator. A second review returned the exact publication date as unchanged. The catalog returned its year. These tests used fixtures, not a household library export.

## Transferring audiobook chapters, December 14

The working checkout and clean export each passed 1,043 tests. The reader build, Compose validation and whitespace checks passed. The local Audiobookshelf metadata parser with its logger stubbed accepted Enve exports of 1, 3 and 2,000 chapters. Reading those results back preserved names, starts and final duration in milliseconds. This exercised the parser without connecting to a running Audiobookshelf instance.

Chrome at 1320 and 390 pixels in dark and parchment themes exercised local JSON and CUE imports, malformed JSON, switching between lookup and file import, runtime mismatch, keeping unsaved edits, names-only replacement and draft export. Only Save chapters issued a chapter write. Exporting, reimporting and saving a temporary managed copy of the 1:40:57.529 LibriVox Alice in Wonderland M4B preserved all four chapter titles and start times.

## Scan exclusions, December 14

The working checkout and clean export each passed 1,049 tests. The reader build, Compose validation and whitespace checks passed. Chrome at 1320 and 390 pixels in dark and parchment modes showed the excluded folder count in Scan libraries, library administration and BookDrop. Removing and replacing a nested .ignore marker triggered automatic rescans on local storage.

A temporary folder containing copies of a lab EPUB and the LibriVox Alice in Wonderland M4B disappeared from the catalog after exclusion and stayed hidden across a server restart. Removing the marker and scanning again restored both IDs. Both files matched the original bytes. Tests covered preserving a Readium locator and tags, a failed second mount, previously indexed multi-disc audio, root and symlink exceptions, NAS folders and stale BookDrop previews. Network share notifications remain unverified.

## Server folder metadata review, December 14

The checkout and clean export each passed 1,052 tests. The reader build, Compose configuration and whitespace checks passed. Chrome at 1320 and 390 pixels in dark and parchment themes exercised a 51-edition library, an empty first page, paging back and forward, selecting and applying fields, and returning after a completed batch. Browser uploads of Audiobookshelf JSON and Calibre OPF passed at both widths in both themes.

A temporary copy of a LibriVox Alice in Wonderland M4B with a test metadata.json accepted a title and tag update. The M4B bytes and all four chapters stayed unchanged. Tests covered duplicate titles, shared folders, stale files, permissions, field locks, malformed metadata, root entries, symlinks, unchanged managed copies and exclusion of a disc between review and apply. Testing used local storage.

## Undoing standalone metadata imports, December 14

The checkout and clean export passed 1,054 tests each. The reader build, Compose configuration and whitespace checks passed. Chrome at 1320 and 390 pixels in dark and parchment themes exercised undo from results and history, cancellation, an intervening edit, stale-preview rejection and a second preview that preserved the newer publisher while restoring three fields.

Tests covered ownership and permission checks, locks, restart, sidecar refresh, hidden editions, consumed previews and the 30-run limit. In an isolated library, a single import replaced titles, authors and tags on copies of a lab EPUB and the LibriVox Alice in Wonderland M4B. Undo restored all six original field values. The media bytes matched the source files. That run covered text fields only.

## Undoing cover and label imports, December 14

The checkout and clean export each passed 1,057 tests with no skips. The reader build, Compose configuration and whitespace checks passed. Chrome completed cover undo in dark mode and contributor label undo in parchment at 1,320 and 390 pixels. The review showed text descriptions for artwork.

HTTP tests restored exact custom JPEG bytes after restart and verified removal of the saved image from the undo table. They also exercised changed covers, locks, missing credits, contributor identity, account isolation and stale previews. On a separate copy of the LibriVox Alice in Wonderland M4B, importing and undoing custom artwork returned the edition to its original state without a cover. The M4B still matched the source byte for byte.

## Calibre catalog backups, December 14

The checkout and clean export each passed 1,061 tests with no skips. The reader build, Compose configuration and whitespace checks passed. Both converters produced identical output for a single synthetic edition using Calibre’s upstream schema and for a separate 100,000-book fixture. The larger conversion yielded 20 files of 5,000 editions in order. The standalone matching endpoint accepted the first and last files. This was a catalog conversion exercise, not a 100,000-file media scan.

Chrome at 1,320 and 390 pixels in both themes exercised both builds. A wrong export stayed local. Switching from Calibre catalog to OPF and back allowed a corrected file. The request included a verified page count and omitted injected private fields. All fields started unchecked. Applying publisher, tags, series and volume number and then undoing the changes passed. API tests also covered incomplete backups, existing output directories, reader permissions, field selection and repeat imports.

## Audiobookshelf activity and long recordings, December 14

The checkout and clean export each passed 1,065 tests with no skips. The reader build, Compose configuration and whitespace checks passed. Chrome at 1,300 and 390 pixels used a loopback Audiobookshelf fixture in dark mode and a generated SQLite backup in parchment. Switching sources cleared the activity filter. Both paths imported a single active title into two private lists and undid the import. The live source test fetched full details for four active titles out of 5,004. The archive test excluded 5,001 unrelated books and activity from other users. An older backup without a session table still matched progress and bookmarks.

A standalone folder scan grouped 500 generated MP3 files into one recording. The reading import verified the ordered tracks, saved a bookmark and resumed at 1,017,900 ms on track 500. Undo restored all three changes, including reading status. Separate tests rejected swapped sizes near the end and an oversized 501-track proof. The fixtures did not exercise a production remote server or physical devices.

## Mixed Audiobookshelf titles, December 14

The checkout and clean export each passed 1,068 tests with no skips. The reader build, Compose configuration and whitespace checks passed. Chrome exercised both builds at 1,300 and 390 pixels in dark and parchment. A loopback source returned one title matching an EPUB and MP3. Each dialog let the reader filter by edition kind and select the correct destination. Reading import created two private lists and restored the audio position at two seconds. Undo removed the lists. Metadata review then applied the same publisher to both editions.

Tests covered renamed copies, reader status with ebook-only progress, a shared finish date, listening sessions, backup cover extraction and playlist positions. FFmpeg converted one portrait fixture into 640 × 640 audiobook artwork and a 461 × 640 book cover. The converter rejected 2,501 mixed titles exceeding the 5,000-edition limit. Production data and mobile clients were outside this exercise.

## Silo v2 catalog and downloads, December 14

The checkout and clean export each passed 1,072 tests with zero skips. The reader build, Compose validation and whitespace checks passed. Chrome made same-origin API requests at 1,300 and 390 pixels against both builds. It signed in, selected the local profile, searched for an author, opened the matching item, compared the first 16 bytes of the EPUB with the fixture and signed out.

HTTP tests verified profile and library scope, independent Silo, Audiobookshelf and native credentials, token rotation, signed artwork after logout, catalog paging, contributor filters, denied downloads, ebook resume and ranges from two distinct MP3 tracks. A separate test split a chapter across files and checked that a replacement invalidates the old file ID. The fixtures used disposable accounts and media. No physical devices or external client releases were exercised. Silo playback sessions, progress sync, annotations and personal collections remain open.

## Silo audiobook sessions, December 14

Both the working checkout and a clean source export passed 1,078 tests with zero skips. The reader build, Compose configuration and whitespace checks passed. The playback tests used FFmpeg recordings and isolated accounts. They covered independent MP3 tracks, byte ranges, attempt and stop retries, expired installation identity, incompatible codecs, account isolation, native resume, listening history, client-managed progress, offline conflicts, filters and resets.

Chrome played an AAC recording in an M4B container at 1,300 and 390 pixels in both builds. The browser sought to two seconds, played, paused and sent its position. A new session and the progress list agreed with the browser within one millisecond in all four runs. These checks used the Silo HTTP interface directly. Mobile apps and external client releases were not exercised. The Silo route currently serves original audio only.

## Silo ebook positions and Notebook, December 14

The checkout and clean source export each passed 1,089 tests with zero skips. Reader build, Compose configuration and whitespace checks passed. Chrome signed into Notebook at widths of 1,300 and 390 pixels in both dark and parchment themes on each build. In all eight runs a note created through the Silo route appeared in Notebook, the browser edit appeared in the Silo list, and a stale edit returned 412.

HTTP tests covered two-way Readium locations, matching fractions, independent narration, stale updates after a reset, PDF page numbering, scoped annotation pages, retries, concurrent updates from the native API, edition checks, deletion and restoration. Fixtures used isolated accounts and a test EPUB and PDF. No mobile devices or external client releases were tested. The iOS Silo adapter requires CFI to send highlights. The server accepts exact Readium locations and rejects CFI. A fraction-only EPUB bookmark approximates its chapter from the reading order.

## Silo manual collections, December 14

The checkout and clean source export each passed 1,093 tests with zero skips. Reader build, Compose configuration and whitespace checks passed. Chrome exercised both builds at 1,300 and 390 pixels in dark and parchment themes. In all eight runs, moving an item down in a Silo-created playlist changed the order returned by the API. Reordering through the API and reloading showed the new order in the browser.

HTTP tests covered mixed MP3, EPUB and PDF collections, repeated entries, persistence across restart, sharing and revoked library access. No mobile devices were tested. Dynamic smart shelves remain separate.

## Silo smart shelves, December 14

The checkout and clean source export each passed 1,095 tests with zero skips. Reader build, Compose configuration and whitespace checks passed. In Chrome on both builds at widths of 1,300 and 390 pixels in dark and parchment themes, renaming an EPUB shelf changed its Silo name and its members excluded the PDF.

HTTP tests checked native rule changes, deletion, mixed ordering with manual collections, account isolation, paging, invalidated cursors, live custom field changes and library grant revocation. Silo reads saved Enve rules. Creating and editing rules uses Enve Library. No mobile devices were used.

## Silo AAC playback, December 14

The checkout and clean source export each passed 1,096 tests with zero skips. Reader build, Compose configuration and whitespace checks passed. A Chrome playback harness using hls.js 1.6.13 at widths of 1,300 and 390 pixels played a converted 30-second M4B on both builds. It sought to 21 seconds, paused, saved progress, stopped and opened a new session. All four resume positions matched the paused time within one millisecond.

With Audiobookshelf routes disabled, HTTP tests requested the last segment of the second MP3 first. FFprobe identified stereo AAC in MPEG-TS. Decoded samples matched the second track's 600 Hz tone. The first segment supported a byte range. Tests checked direct playback preference, incompatible devices, progress on the book timeline and revoked URLs after stop. Output uses a single 128 kbps rate. Released Silo clients and mobile devices were not exercised.

## Adaptive audiobook playback, December 14

The checkout and clean source export each passed 1,101 tests with zero skips. Reader build, Compose configuration and whitespace checks passed. The first run exposed an extra directory in the MP3 conversion cache. Creating HLS storage only when needed restored the original cache behavior.

Chrome with hls.js 1.6.13 played a two-track audiobook through a native login with both compatibility modes off. At widths of 1,300 and 390 pixels on both builds the player switched from 64 to 128 to 96 kbps and sought to 41 seconds in the second track. The Silo route passed the same switches on one track and resumed within one millisecond of the saved position. With Chrome throttled to 14,500 bytes per second, the player automatically moved from 128 to 64 kbps. After the throttle was lifted the final clean export run reached 96 kbps.

FFprobe checked segment timing across all rates. HTTP tests covered bandwidth caps, fixed rates, aligned tracks, decoded tones, concurrent reads, byte ranges, revoked sessions, stale manifests and restricted libraries. This was a browser playback harness with generated recordings. The mobile providers still use direct streams. No mobile devices were used.

## Grouped smart shelf rules, December 14

The checkout and clean source export passed 1,105 tests each with zero skips. Reader build, Compose configuration and whitespace checks passed. Chrome exercised the new editor at widths of 1,300 and 390 pixels in both dark and parchment themes, with and without compatibility routes on both builds. All 16 runs created a shelf, entered multiple values, rejected a reversed year range, selected a library, previewed matches, saved a one-book limit, reversed the sort and removed a rule group. The browser and API showed the expected book after each save.

HTTP tests covered v2 previews, creation, revision conflicts, cross-library queries, permissions, live membership, private reading state and native editing after a restart with Silo disabled. Standard Enve filters remain read-only through Silo. The mobile providers' shelf list and page contracts were inspected. No devices or released clients were run.

## Audiobookshelf ebook progress, December 14

The checkout and a clean source export each passed all 1,115 tests with zero skips. Reader builds, Compose validation and whitespace checks passed. The initial export run encountered a broken pipe when FFprobe finished reading an HLS sample early. The test now probes a temporary segment file and still decodes each complete stream and checks both tones.

Chrome exercised both builds at 1,300 and 390 pixels in dark and parchment themes. A simulated live source and a generated SQLite backup each restored 37.5% for a matching EPUB. Undo removed the imported position and both new collections. In a separate check, an Audiobookshelf API update opened an eight-page PDF on page four. Opening the book left the approximate position intact. Moving forward saved page five.

Tests cover independent listening and reading progress, account isolation, download restrictions, file mismatches, stale writes, resets, exact location protection and fingerprinted Enve exports. These checks used local fixtures. A production library migration and third-party ebook reader sessions remain unverified.

## Batch progress and comic clients, December 14

The checkout and clean source export each passed all 1,122 tests with no skips. The reader and archive builds, Compose validation and whitespace checks passed. Integration tests exercised mixed audiobook and ebook completion, account restrictions, stale updates, ordered row failures, rating and locator preservation, original CBZ and CBR downloads, playlists and persistence across restart.

Chrome exercised the standalone server and the rebuilt export at 1,300 and 390 pixels in both themes. A batch finished a PDF and EPUB. Reopening them restored Reading and Unread respectively, and the PDF resumed on page four of eight. A CBZ in dark mode and a CBR in parchment each opened on page two from a client update. Turning the page returned the string "3" and a progress fraction of 0.5 to the compatibility API. The checks used generated archives and HTTP clients. External comic reader ordering and hardware remain unverified.

## Audiobookshelf account history, December 14

The checkout and clean export each passed 1,126 tests with zero skips. Reader and archive builds, Compose configuration and whitespace checks passed. Both builds served an isolated account to aioaudiobookshelf 0.2.2. Login and the account request returned 206 progress records and 2,202 audio bookmarks. Refresh preserved the progress list and the client retrieved its active audiobook.

Separate SQLite fixtures exercised 50,001 ebook finish records and 10,007 bookmarks across six recordings. Account responses exposed the full totals and the final pages returned the one remaining position and seven remaining bookmarks. Tests also checked mixed-format ordering, equal timestamps, changed files, playback resets, another account and a restricted library. These checks used generated local data. Production migration remains unverified.

Chrome repeated the mixed finish, PDF resume and two-way comic page checks on both builds at widths of 1,300 and 390 pixels in dark and parchment themes. The iOS and Android Audiobookshelf providers both consume the account response. Neither app was run on a device.

## Numbered Audiobookshelf imports, December 14

The checkout and clean export each passed all 1,134 tests. Reader and archive builds, Compose configuration and whitespace checks passed. Tests covered a 5,004-title live fixture, combined libraries, activity and cover filters, paired editions, changed selections and invalid requests.

Chrome on both builds tested a local Audiobookshelf API fixture in dark mode and a generated SQLite backup in parchment at 1,300 and 390 pixels. The second batch of 26 matching titles contained one ebook. Import restored 37.5% progress and created two private collections. Undo cleared the position and removed both collections. Changing the live selection before another preview returned 409. Enabling covers in metadata review reduced a 2,500-title batch to 50 and reset the number to one.

These checks used disposable data. They do not measure a production library, cross-batch playlist ordering or native device behavior.

## Audiobookshelf playlist imports, December 14

All 1,140 tests passed in the working checkout and clean export, with zero skips. Reader and archive builds, Compose configuration and whitespace checks passed. The live fixture included 5,004 titles. Tests checked repeat positions, case-sensitive names, user and library scope, conflicting options, duplicate names and counts for skipped entries.

Chrome tested both builds at 1,300 and 390 pixels against an isolated live API fixture in dark mode and a generated SQLite backup in parchment. The preview reported one skipped podcast episode. The saved private collection returned the audiobook, ebook and repeated audiobook in that order. Undo removed the collection. The exact 30% Readium locator and timestamp survived both operations. Numbered imports and stale-selection handling also passed again.

Playlist-only import is a separate pass for each named playlist. It does not join partial lists across batches. Production sources and native playback were outside these checks.

## Player sign-ins and ebook visibility, December 14

All 1,148 tests passed in the checkout and clean export with zero skips. Reader and archive builds, Compose configuration and whitespace checks passed. Tests covered upgrades from the old player session table, refresh and revocation, stream links, other accounts and active native sessions. Reading tests checked exact locator preservation, reset, restart, mixed batches and independent visibility per reader.

Chrome on both builds used disposable accounts at 1,300 and 390 pixels in dark and parchment themes. Checks covered canceling and confirming sign-out, an already-ended session, long client labels, an empty list and paging across eleven sign-ins. The revoked player received HTTP 401 and the other player stayed connected. A hidden eight-page PDF opened on page four in Enve. Saving page five restored it to Continue Reading.

The checks used the compatibility API directly. Physical devices, downloaded copies and already-open network responses were not part of the sign-out test.

## Silo and combined player sign-ins, December 14

The checkout and clean export each passed all 1,153 tests with zero skips. Both reader and archive builds, Compose configuration and whitespace checks passed. Disposable sessions covered upgrades, provider discovery, account and protocol isolation, revocation during ranged audiobook playback, stable session paging and signed cover links across credential refresh and restart. A restored snapshot retained the Readium locator and removed both kinds of sign-in.

Chrome exercised the combined list at 1,300 and 390 pixels in both themes. In separate runs the Silo-only list returned from the last page after revoking the eleventh player and the menu stayed hidden with both adapters disabled. No physical devices or production accounts were used. A player retaining valid credentials can log in again.

## Silo listening snapshots, December 14

The checkout and clean export each passed 1,157 tests with no failures or skips. Reader builds, the exported archive build, Compose validation and whitespace checks passed. Chrome at 1,300 and 390 pixels on both builds requested a snapshot, retried it and downloaded an ebook range using the same profile.

HTTP tests covered frozen pages across playback edits and a server restart, account isolation, invalid cursors, expired requests, changed grants, removed recordings, quota enforcement and rounding near the end of a recording. Importing and undoing a verified second-track position invalidated older snapshots. Recovery cleared snapshot data and credentials.

An in-memory SQLite rehearsal with synthetic playback rows and a fixed edition version returned 100,000 distinct items across 500 pages in order. A 100,001-item attempt returned a size error and left no pages. This measures the protocol bounds. Real storage throughput and third-party client behavior remain unverified. Both Enve mobile adapters currently submit progress through the existing batch endpoint. No devices or production accounts were used.

## Audiobookshelf e-reader delivery, December 14

The checkout and clean export each passed 1,163 tests with zero skips. The reader builds, exported archive build, Compose validation and whitespace checks passed. HTTP tests covered personal recipients, failed list validation, permission changes, shared provider access, ambiguous names, private libraries and duplicate attempts across both APIs, including removal and re-creation of a recipient.

Chrome at 1,300 and 390 pixels on both builds signed in, updated a personal device and reauthorized through the Audiobookshelf routes. A loopback SMTP server received the original EPUB, PDF, CBZ and CBR attachments byte for byte. This exercised the browser API with disposable accounts and synthetic books. External SMTP providers, inbox receipt and physical readers remain unverified.

## Audiobookshelf listening history by date, December 14

The checkout and clean export each passed 1,169 tests with zero skips. Reader builds, the exported archive build, Compose configuration and whitespace checks passed. Chrome at 1,300 and 390 pixels in both themes exercised date ranges and skipped sessions through live and backup previews. An EPUB progress import, private collection creation, undo and changed-batch rejection succeeded with the new controls.

A generated SQLite backup exceeded the single-import limit with 20,001 sessions. Two consecutive UTC ranges recovered 10,080 and 9,921 distinct session starts. A separate two-track recording retained a 5.25 to 7.125 second interval across the track boundary, avoided duplicates on reimport and removed the session on undo. These checks used test accounts and generated media.

A separate rescan check identified the issue addressed in [Appended audiobook tracks](#appended-audiobook-tracks-december-14). Appending a third track to an indexed two-track folder created a new book ID with no playback position. The prior ID returned 404 and removing the added track triggered the incomplete-album guard. The reproduction used a temporary scan folder.

## Appended audiobook tracks, December 14

Both the checkout and clean export passed all 1,174 tests with no skips. Compose configuration, reader builds, the exported archive build and whitespace checks passed. In Chrome at 1,300 and 390 pixels in dark and parchment themes, the library scan button picked up a third track. After reopening the original book, the player resumed at five seconds on part two of three. Both builds passed this workflow.

A disposable folder that previously changed book ID and hid the 5,100 ms position retained both on rescan. Additional tests covered single-track expansion, stale manifest rejection, Silo resume after restart, invalidated snapshots, Audiobookshelf visibility, reset timestamps, private bookmarks, edited chapters and the transition from the old end into the first new track. Rewriting the first track or inserting a track mid-playlist created a separate edition. The check used generated recordings on local storage. Previously separated editions were left alone.

## Network share checks, December 14

Both the checkout and clean export passed all 1,177 tests without skips. Compose validation, reader builds and the exported archive build passed. Chrome displayed the mount warning in the scan dialog and library editor at 1,320 and 390 pixels in dark and parchment themes on both builds.

Temporary folders simulated an incorrect volume with unrelated files, missing and malformed markers, and a symlink to a matching marker. The catalog and Readium locator survived, downloads failed while the marker was wrong, and the same edition downloaded again after recovery. A watched library with EPUB and MP3 sources indexed neither until both passed, then recovered automatically. In a separate run, replacing an unmarked source while scanning a second tree of 1,000 directories stopped the scan with zero books marked missing. Live SMB and NFS outages remain untested.

## Store edition matching, December 14

All 1,186 tests passed without skips in the checkout and clean export. Reader builds, the exported archive build, Compose configuration and whitespace checks passed. Chrome at 1,320 and 390 pixels in both themes switched between Google volume ID, ISBN and Apple Books ID, opened a field review, and displayed a migration comparison for a renamed title on both builds. A desktop save and reopen reused the selected Apple Books ID.

Live Apple lookups returned Alice’s Adventures in Wonderland for ebook 510986661 and audiobook 1598716927. Requesting audiobook metadata with the ebook ID returned no match. Google volume tests used a local response with a mixed-case, hyphenated ID. Disposable Enve servers verified copying store IDs, catalog history matching and a duplicate warning for a renamed edition. No production catalog or phone was used.

## Catalog details on media copies, December 14

The checkout and clean export each passed 1,190 tests without skips. Reader builds, the exported archive build, Compose configuration and whitespace checks passed. At 1,320 and 390 pixels in both themes, Chrome opened Catalog details and queued an EPUB and MP3 from a disposable Audiobookshelf API fixture on both builds. A search for the imported tag returned both books. The EPUB filter reduced the count to one.

Tests covered a supplementary PDF, audio-only credits, protected existing copies, missing source fields, a changed series, zero and fractional sequence numbers, invalid dates, a tag change during transfer and a Grimmory copy. The service uses the first Audiobookshelf series. This run used temporary servers and synthetic books. No mobile device or production library was involved.

## Source covers on media transfers, December 14

The checkout and clean export each passed 1,195 tests with no skips. Reader and archive builds, Compose configuration and whitespace checks passed. After adding the database space estimate to the confirmation screen, Chrome passed at 1,320 and 390 pixels in both themes in the checkout and the export with the updated browser module. The test selected an EPUB and an MP3, checked that cover copying started off, enabled it, checked the 4 MiB maximum estimate and verified two local custom covers.

Two isolated Enve servers transferred custom artwork. The destination still served the JPEG after stopping the source and restarting the destination. Audiobookshelf and Grimmory fixtures exercised authenticated artwork routes, distinct edition requests, missing or invalid images, access denial, retries, skipped supplements and preservation of existing copies. Undo hid a copied cover and restore returned the same bytes. A subsequent cover reset protected the edited edition. Both native clients use the existing book cover route. No production library or mobile device was used.

## Reviewing duplicate candidates across pages, December 14

The checkout and clean export each passed 1,198 tests without skips. Reader and archive builds, Compose validation and whitespace checks passed. The browser uses the existing preview and decision endpoints. Neither native catalog client consumes the admin report.

Chrome exercised 32 paired source records with identical titles and distinct author credits in an isolated Audiobookshelf fixture. In both builds at 1,320 and 390 pixels, in both themes, an administrator narrowed 64 results to ebooks, skipped a candidate, advanced across source pages and returned to the filtered list. Searching by author opened the correct EPUB and expanded its comparison. Undo updated counts without rerunning the check. A downloaded report retained all rows and the updated totals while omitting author search data, source IDs and revision tokens. Changing the author at the source invalidated the result on reopening.

A separate desktop Chrome test supplied simulated preview responses for 50,000 paired titles over 2,000 pages. Both passes completed, only 25 results rendered at a time, and a search for the final author returned both formats. Opening the ebook fetched one more page and focused the correct edition. A Node test updated the final edition in a 100,000-row report and rejected an oversized report. These are client capacity checks. They do not measure throughput on a live source or network share.

## Ebook and audiobook contributor credits, December 14

The checkout and clean export each passed 1,205 tests with no skips. Reader builds, archive builds, Compose configuration and whitespace checks passed. Chrome exercised three workflows at 1,320 and 390 pixels in both themes in both builds. The editor filled an empty EPUB credit while preserving a manually assigned illustrator, saved and protected a translator, and showed the saved names in the book and People views after reload. Calibre OPF import preserved a translator and a refined illustrator while excluding an unrelated backup contributor. A move between two isolated Enve servers showed the credits before copying and preserved edited credits in the destination.

Tests cover EPUB 2 attributes, EPUB 3 refinements, several roles for one person, an editor without an author, case-insensitive deduplication, author writeback protection, scoped search and facets, account visibility, locks, restart, reviewed catalog imports and recovery from two tagged MP3 tracks. The audio tests used generated tracks. Tag availability in other recordings depends on what the source supplies. Both native catalog clients still receive their existing author and narrator fields. The additional credits were exercised in the server and browser only.

## Provider ratings, December 14

The checkout and clean export each passed 1,208 tests without skips. Reader and archive builds, Compose configuration and whitespace checks passed. Chrome exercised both trees at 390 and 1,320 pixels in dark and paper themes. Using a controlled Google Books response, the match showed 4.25 out of 5 from 42 ratings and left the score unchecked. Selecting only the score saved it to the detail page without changing personal stars. Removing it in the editor and enabling rating refreshes for a library both worked. API tests covered two readers, locks and migration. Live providers and mobile clients were outside this check.

## Calibre-Web Automated EPUB percentages, December 14

The checkout and clean export each passed 1,216 tests without skips. Reader and archive builds, Compose configuration and whitespace checks passed. Both converters produced identical JSON for an isolated pair of SQLite backups. A second test used Calibre’s full catalog schema. Chrome at 390 and 1,320 pixels in paper and dark themes previewed a 37.5% bookmark, imported it with a private shelf and exercised undo on both builds.

API tests checked account isolation, UTC precision, byte mismatch and removal of the saved percentage on undo. The converter skipped multiple formats, ambiguous reading states, invalid dates and absent size data. Only an approximate percentage transfers. No live Calibre-Web Automated database, household library or mobile device was used.
