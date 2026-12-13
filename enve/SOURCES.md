# Source and notices

**This is a modified version of BookOrbit and is not an official BookOrbit release.** Modified December 12, 2026. See the [additional terms](../ADDITIONAL_TERMS.md).

The default installation runs one application with PostgreSQL. It includes native club membership, nominations, votes and checkpoint discussions, private journals, Magic Shelves, Enve themes and third-party reader access. The source trees of the earlier separate services remain in this repository for reference and standalone use. This repository starts with a source snapshot of [Enve Library at 7acc258](https://github.com/opisaac9001/Enve-Library-History/tree/7acc258001ba5956e14844f72d006edf53e75e11). The [original commit history and contributors](https://github.com/opisaac9001/Enve-Library-History/graphs/contributors) remain available in Enve-Library-History. The initial commit records the import. Copyright remains with the respective authors. AI assistance included Codex implementation and testing and Claude Fable design discussions and interface work.

## Grimmory

Based on Grimmory 3.6.0 at `9b7772ce139f526640edd8cfd61bc5fe3b2c45f9`. Copyright 2026 The Grimmory Contributors. Includes work from BookLore and its contributors, copyright 2024–2026. See [NOTICE](../grimmory/NOTICE) and [LICENSE](../grimmory/LICENSE).

## BookOrbit

[Powered by BookOrbit](https://github.com/bookorbit/bookorbit)

Copyright (C) 2025-2026 neon. Additional copyright is held by the respective BookOrbit contributors.

Original project: <https://github.com/bookorbit/bookorbit>

Licensed under the GNU Affero General Public License, version 3 only, with additional terms. This software is provided without warranty. You may redistribute and modify it under those terms.

This is a modified version of BookOrbit and is not an official BookOrbit release. Based on revision `1cdf39a9d92eff534fe11ae580a84716768b7907`. See [LICENSE](../LICENSE), [NOTICE](../NOTICE) and [additional terms](../ADDITIONAL_TERMS.md).

## Enve Book Club

Copyright 2026 Isaac Lamb. Based on revision `3e5a99c18788bce3f5a85ae732e6082f651fae5d`. See [LICENSE](../book-club/LICENSE), [NOTICE](../book-club/NOTICE.md) and [third-party notices](../book-club/THIRD_PARTY_NOTICES.md).

## Readium

The web reader uses the Readium TypeScript Toolkit with Navigator 2.19.0 and Shared 2.11.0. The [navigator patch](../patches/@readium__navigator@2.19.0.patch) removes frame script injection and disables scripting in the reflowable EPUB sandbox. The existing Foliate components provide EPUB parsing, asset streaming, CFI support, annotations and the classic renderer. [Readium and related notices](../client/public/readium-notices.txt) are also available from the app’s legal notices.

## Notebook imports

Enve Library reads the [Markdown notebook export](../grimmory/frontend/src/app/features/notebook/components/notebook/notebook.component.ts) and [Book Club journal export](../book-club/src/journal.mjs). The [importer](../client/src/features/notebook/transfer/) converts selected entries into the signed-in reader’s private journal. The [server](../server/src/modules/book-journal/) checks book access and recognizes repeat imports within that account. Readers can also [import yearly goals](../client/src/features/reading-goals/) separately from Book Club exports. Hearth, the dashboard, history and statistics use the library’s own reading records.

## Enve Book Player

[Native sessions and Hearth](PLAYER_API.md) extend the library API with first-party discovery, resume positions, yearly goals and club meetings. The [web app](../client/src/features/hearth/) and mobile clients share the same per-user library. Audio streaming supports byte ranges for seeking and resuming downloads.

## Corresponding source

Use the source link in the running service to find its build revision. Operators distributing modified builds must offer their users the matching source, including build files and modifications. Publish your changes and adjust source URLs to your repository if you maintain a downstream fork. Retain the licenses and notices when redistributing the code.

## Discovery and reading lists

The mixed catalog draws on [Silo Server](https://github.com/Silo-Server/silo-server/tree/a292b73f7e1c41de05daf660efd89fee2c1662e5). Up next draws on [Komga read lists](https://komga.org/docs/guides/readlists/) and [Audiobookshelf playlists](https://github.com/advplyr/audiobookshelf/blob/v2.38.0/server/controllers/PlaylistController.js). Enve stores each reader’s order in its own database.

The synchronized EPUB controls draw on [Storyteller](https://gitlab.com/storyteller-platform/storyteller/-/tree/027b41cc5ddfbb644fb367c5c6759154a116c613) and [Silveran Reader](https://github.com/kyonifer/Silveran-Reader/tree/669a56903316fa51bf9c2850bdc89d9bbcac37dc). The links point to the reviewed revisions. The reader uses the EPUB’s own timed passages and audio.

## Audiobook design references

The listening shelves, session reporting and single-file export draw on [Audiobookshelf 2.38.0](https://github.com/advplyr/audiobookshelf/releases/tag/v2.38.0) and its [server source at 282746f](https://github.com/advplyr/audiobookshelf/tree/282746f049991127e174c496463ad9bcd7a36674). These features run in Enve Library using its own media manifest, account permissions and PostgreSQL data. No Audiobookshelf service is required.
