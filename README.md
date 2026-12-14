<img src="web/enve-library.svg" width="88" alt="Enve Library bookcase" />

# Enve Library

[Enve Book Player for iOS](https://apps.apple.com/us/app/enve-book-player/id6757518773) · [Android](https://play.google.com/store/apps/details?id=com.enve.app) · [Player guides](https://envemedia.com/docs/) · [Enve Media](https://envemedia.com/) · [Buy me a coffee](https://buymeacoffee.com/envebookplayer)

A self-hosted home for ebooks, audiobooks and book clubs. Connect Enve Book Player and the browser to one Enve Library address. Each reader has their own queue, reading positions, bookmarks and notes.

[Run locally](#run-locally) · [What works on main](#what-works) · [Player API](#player-contract) · [Credits and licenses](#source-and-licenses)

**Installing from `main`?** This development build requires a running Grimmory server for accounts, catalog access and media. Use a separate test database. There is no automatic import from an older installation.

## Reading Room

The gallery previews the **standalone build in development**. It manages its own accounts, catalog and media. The standalone server and some of the tools pictured here are still awaiting release on `main`.

![Hearth with Dracula by Bram Stoker, four other books in progress, a reading goal and a week of activity](screenshots/Hearth.png)

The gallery follows a demo reader through a real collection. Open *Dracula* in Readium or pick up the LibriVox dramatization of *Alice in Wonderland*. The test server also indexed 29,998 Project Gutenberg editions from a read-only folder. The demo account supplies the progress, ratings and goals. The phone screenshots show the responsive web interface.

| View | Desktop | Phone |
| --- | --- | --- |
| Hearth | [Continue reading](screenshots/Hearth.png) · [Parchment](screenshots/Light.png) | [Continue listening](screenshots/Mobile.png) · [Parchment](screenshots/HearthParchmentPhone.png) |
| Discover | [Browse covers](screenshots/Library.png) | [Browse covers](screenshots/DiscoverPhone.png) |
| Large library | [Project Gutenberg](screenshots/Gutenberg.png) | [Sherlock Holmes search](screenshots/GutenbergSearchPhone.png) |
| Audiobook | [Alice in Wonderland](screenshots/Player.png) | [Player controls](screenshots/PlayerPhone.png) |
| Readium | [Dracula](screenshots/Reader.png) | [Dark](screenshots/ReaderPhone.png) · [Parchment](screenshots/ReaderParchment.png) |
| Catalog table | [Browse editions](screenshots/CatalogTable.png) | [Browse editions](screenshots/CatalogTablePhone.png) |
| Chapter editor | [Edit chapters](screenshots/AudiobookChapters.png) | [Edit chapters](screenshots/AudiobookChaptersPhone.png) |
| Cover editor | [Manage covers](screenshots/NativeCover.png) | [Manage covers](screenshots/NativeCoverPhone.png) |
| Listening history | [Listening activity](screenshots/ListeningHistory.png) | [Listening activity](screenshots/ListeningHistoryPhone.png) |

<p>
  <a href="screenshots/Mobile.png"><img src="screenshots/Mobile.png" width="242" alt="Continue listening to Alice in Wonderland from Hearth" /></a>
  <a href="screenshots/DiscoverPhone.png"><img src="screenshots/DiscoverPhone.png" width="242" alt="Discover showing Alice in Wonderland and Moby Dick" /></a>
  <a href="screenshots/ReaderParchment.png"><img src="screenshots/ReaderParchment.png" width="242" alt="Dracula, chapter XII in Readium with the parchment theme" /></a>
</p>

## Reading with Enve

Hearth keeps the current book, other active reads and recent additions together. Choose the palette button beside Up next to switch between the warm dark theme and light parchment.

### EPUB reader

Open a book from Hearth or its details page to read in the browser. Readium opens reflowable and fixed-layout EPUBs. The chapter menu and reading position are available in both the warm dark and parchment themes.

[![Readium reader on desktop with the chapter menu and page controls](screenshots/Reader.png)](screenshots/Reader.png)

<p>
  <a href="screenshots/ReaderPhone.png"><img src="screenshots/ReaderPhone.png" width="250" alt="Readium on a phone in the warm dark theme" /></a>
  <a href="screenshots/ReaderParchment.png"><img src="screenshots/ReaderParchment.png" width="250" alt="Readium on a phone in the light parchment theme" /></a>
</p>

[Fixed-layout EPUB on desktop](screenshots/FixedReader.png) · [Fixed-layout EPUB on a phone](screenshots/FixedReaderPhone.png)

Use **Bookmark** to save your place or select text and choose **Save highlight**. Open **Saved marks** to jump back to a passage, add a private note or delete a mark. Enve stores marks with the signed-in account and the book edition, so the browser and Enve Book Player can use the same saved passages.

[![An EPUB passage highlighted in the browser](screenshots/ReaderHighlight.png)](screenshots/ReaderHighlight.png)

[Saved marks on a phone](screenshots/ReaderMarksPhone.png)

## Run locally

Use Node.js 26 and a working Grimmory account with access to a library. The server uses Node’s built-ins. The browser EPUB reader is bundled from the pinned Readium packages. Run these commands from the folder containing this README.

```sh
npm ci --ignore-scripts
npm test
GRIMMORY_URL=http://127.0.0.1:6060 npm start
```

Open [Enve Library](http://127.0.0.1:8090) and sign in with the same credentials. To use Docker with a reachable Grimmory host, set `GRIMMORY_URL` and `PUBLIC_ORIGIN` in a local .env file, run `docker compose up --build -d` and visit the configured origin. The Compose default is [localhost](http://localhost:8090). The container needs network access to Grimmory.

| Setting | Default | Purpose |
| --- | --- | --- |
| GRIMMORY_URL | http://127.0.0.1:6060 | Private upstream address for a direct Node launch. Omit the API suffix. |
| HOST and PORT | 127.0.0.1 and 8090 | Enve HTTP listener. Compose binds only the host loopback port. |
| PUBLIC_ORIGIN | Local HTTP origin | Set to the exact public HTTPS origin behind a reverse proxy. Enables secure cookies. |
| DATA_DIR | ./data | Private SQLite database for sessions, positions, activity, marks and clubs. |
| CLUB_BLOCKED_WORDS | Empty | Optional comma-separated words for club names and discussions. |

For a phone, use a trusted HTTPS reverse proxy with a dedicated origin, forward Authorization and Range, and set PUBLIC_ORIGIN to that origin without a trailing slash. In **Enve Book Player → Add Source → Enve Library**, enter the public origin and sign in. Keep the upstream address private. Use TLS or a private local connection between services. Do not expose the development listener to the public internet.

## What works

- **Hearth** displays recent reading and listening positions separately, active club reads and recent arrivals.
- **Library** searches titles, authors and tags. Combine tags and a file format, then save the filters as a private smart shelf. Catalog paging accepts up to 200 entries per request. Downloads require the account’s download permission.
- **Reading status and ratings** are private to the account and independent of the saved reading position.
- **Reading** stores Readium locators for EPUBs and page numbers for fixed-page formats. Open reflowable or fixed-layout EPUBs in the browser or in Enve Book Player. The browser keeps reading positions in sync across sessions.
- **Audio** streams one or more tracks, supports byte ranges and reports conflicts between devices. The browser requires a codec it can play.
- **Clubs** use the library session. Mobile routes handle invitations, voting, book selection, meetings, attendance, discussions and archives. In the browser, create a club, invite a reader, vote, start a read, set a checkpoint and post to a discussion.
- **Up next and Notebook** keep a private ordered queue and personal notes for each account. The web editor checks the note revision before saving so an older draft cannot silently overwrite a newer edit.

The browser ebook reader uses Readium as its only renderer. Enve stores smart shelves, personal ratings and reading statuses in its own database. Grimmory currently supplies accounts, access rules, catalog metadata, scanning, cover images, book files, collections and audio track information. Enve owns the mobile API, its own user interface, sessions, reading history, positions, bookmarks, annotations and club data. Enve progress lives in the Enve database. It is not mirrored into Grimmory's own reader.

## Player contract

All paths below start at `/api/v1`. Discovery is public. Native login accepts username, password and clientKind set to native. Send the access token using the Bearer authorization scheme. Rotate both tokens together when refreshing. Browser logins use a twelve-hour HttpOnly cookie. Support is determined by the features in the discovery response.

| Area | Routes |
| --- | --- |
| Identity | GET /enve, GET /enve/endpoints, GET /auth/login-options, POST /auth/login, GET /auth/me, POST /auth/refresh, POST /auth/logout |
| Catalog | GET /libraries, POST /libraries/{id}/books, POST /books/query, GET /books/search, GET /search, GET /collections, GET /collections/{id}/books |
| Smart shelves | GET /books/tags, GET and POST /smart-scopes, GET, PATCH and DELETE /smart-scopes/{id}, POST /smart-scopes/{id}/books/query |
| Reading status and rating | PATCH /books/{id}/status, PATCH /books/{id}/personal-rating |
| Files | GET /books/{id}, GET /books/{id}/cover, GET /books/files/{fileId}/download |
| Sync | GET /enve/hearth, POST /enve/positions, GET and PUT /reading-progress, DELETE /reading-progress/{fileId} |
| Playback | GET /audiobooks/{id}/manifest, GET /audiobooks/{id}/assets/{assetId}/content, GET, PUT and DELETE /audiobooks/{id}/playback-state |
| Marks | GET and POST /books/{id}/bookmarks, /books/{id}/annotations and /audiobooks/{id}/bookmarks. Filter EPUB marks with `readerFileId`. PATCH and DELETE by appending the mark ID. |
| Personal | GET /enve/notebook, GET and PATCH /books/{id}/personal-note, GET /enve/queue, PUT and DELETE /enve/queue/{id}, PUT /enve/queue/{id}/order |
| Listening history | GET /enve/listening-week?offsetMinutes=480. The query uses the browser’s UTC offset in minutes. |
| Activity | POST /books/files/{fileId}/sessions, GET /books/{id}/sessions |
| Clubs | GET and POST /clubs, POST /clubs/join, GET /clubs/agenda, GET /clubs/reading/{bookId}, GET /clubs/{id}, membership, ballot, discussion and meeting actions under /clubs/{id} |

Read the catalog before sending file-only requests. The server binds each file ID to the reader's catalog and checks current visibility before serving it. The edition fingerprint uses file identity and metadata. An in-place replacement with identical metadata can evade detection. Reimport changed files under a new file ID. Keep one data directory per upstream instance. Protect and back up the entire directory while stopped. It holds private notes and upstream access and renewal tokens. Enve session tokens are stored as hashes.

## Limits and verification

See the [live verification report](VERIFICATION.md). The test suite runs against a temporary HTTP fixture. It covers session rotation, page boundaries, user isolation, permission changes, conflicting playback writes, resets, private marks, activity deduplication and club discussion visibility. Full mobile app regression testing is still required. Password login only. No single sign-on, device push events, browser PDF and comic readers, catalog administration, provider-specific integrations, advanced analytics or automatic data migration. Some mobile actions will be unavailable. The Enve list of shelves is read-only. Use Grimmory for administration.

## Source and licenses

The source export includes the Grimmory backend under `vendor/grimmory/backend`. To build it, use JDK 25 and run `./gradlew --no-daemon bootJar` there. Its JVM needs `--enable-preview --enable-native-access=ALL-UNNAMED`. Configure MariaDB and file storage separately. A running Grimmory installation can also serve as the upstream. Run `sh export.sh /absolute/path/to/new-directory` to assemble a fresh source tree and run its tests. Runtime data and environment files are excluded.

Enve Library is distributed under the [GNU AGPL v3](LICENSE). Keep the corresponding source available to network users at the version you deploy.

- Grimmory 3.6.0, based on revision `9b7772ce139f526640edd8cfd61bc5fe3b2c45f9`. Copyright 2026 The Grimmory Contributors. Includes work by BookLore and its contributors. [License](vendor/grimmory/LICENSE) · [Notice](vendor/grimmory/NOTICE) · [Enve changes](vendor/grimmory/ENVE-MODIFICATIONS.md)
- Enve Book Club, based on revision `3e5a99c18788bce3f5a85ae732e6082f651fae5d`. Copyright 2026 Isaac Lamb. The shared HTTP helpers provide input validation, invitation codes and filtering. [License](vendor/club/LICENSE) · [Notice](vendor/club/NOTICE.md) · [Third-party notes](vendor/club/THIRD_PARTY_NOTICES.md)
- Readium TypeScript Toolkit. [License and source notes](vendor/readium/NOTICE.md)

<small>Powered by Grimmory, Enve Book Club, Enve Book Player, Readium, Node.js and SQLite.</small>
