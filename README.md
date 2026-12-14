<img src="web/enve-library.svg" width="88" alt="Enve Library bookcase" />

# Enve Library

[Enve Book Player for iOS](https://apps.apple.com/us/app/enve-book-player/id6757518773) · [Android](https://play.google.com/store/apps/details?id=com.enve.app) · [Player guides](https://envemedia.com/docs/) · [Enve Media](https://envemedia.com/) · [Buy me a coffee](https://buymeacoffee.com/envebookplayer)

A self-hosted catalog, audiobook player and book club service for Enve Book Player. Point the web interface and both mobile apps at one Enve Library address. A reader can open a book on a phone, listen in the browser and return to the same page on a tablet.

**Development preview.** Enve Library runs its own catalog, accounts and media storage. Standalone mode supports [single sign-on](#single-sign-on), [browser folder management and read-only scans](#scan-an-existing-collection), browser uploads, [BookDrop review](#review-bookdrop-imports), [scheduled scans](#schedule-scans), [library moves](#move-cataloged-books), [metadata matching](#metadata-settings-and-refreshes), [cover editing](#manage-covers), [Audiobookshelf migration](#move-from-audiobookshelf), [book delivery](#book-delivery), Readium, audiobook playback and the Enve API. Kobo delivery and some administration and metadata workflows still require the optional Grimmory connection. Test with a fresh data directory while migration support is in development.

[First installation](#first-installation) · [Move both libraries](#move-your-ebooks-and-audiobooks) · [Interactive roadmap](https://envemedia.com/library/roadmap/) · [Feature gaps](ROADMAP.md) · [Verification history](VERIFICATION.md)

## Reading Room

Hearth keeps the current book, other active reads and recent additions together. Choose the palette button beside Up next to switch between the warm dark theme and light parchment. On phones the player sits above the Hearth, Discover, Listen, Clubs and Notebook tabs.

![Hearth with Dracula by Bram Stoker, four other books in progress, a reading goal and a week of activity](screenshots/Hearth.png)

The gallery follows a demo reader through a real collection. Open *Dracula* in Readium or pick up the LibriVox dramatization of *Alice in Wonderland*. The test server also indexed [29,998 Project Gutenberg editions](VERIFICATION.md#large-catalog-checks-december-13) from a read-only folder. The demo account supplies the progress, ratings and goals. Some setup guides below use sample data to illustrate specific cases.

| View | Desktop | Phone |
| --- | --- | --- |
| Hearth | [Continue reading](screenshots/Hearth.png) · [Parchment](screenshots/Light.png) | [Continue listening](screenshots/Mobile.png) · [Parchment](screenshots/HearthParchmentPhone.png) |
| Discover | [Browse covers](screenshots/Library.png) | [Browse covers](screenshots/DiscoverPhone.png) |
| Large library | [Project Gutenberg](screenshots/Gutenberg.png) | [Sherlock Holmes search](screenshots/GutenbergSearchPhone.png) |
| Audiobook | [Alice in Wonderland](screenshots/Player.png) | [Player controls](screenshots/PlayerPhone.png) |
| Readium | [Dracula](screenshots/Reader.png) | [Dark](screenshots/ReaderPhone.png) · [Parchment](screenshots/ReaderParchment.png) |

<p>
  <a href="screenshots/Mobile.png"><img src="screenshots/Mobile.png" width="242" alt="Continue listening to Alice in Wonderland from Hearth" /></a>
  <a href="screenshots/DiscoverPhone.png"><img src="screenshots/DiscoverPhone.png" width="242" alt="Discover showing Alice in Wonderland and Moby Dick" /></a>
  <a href="screenshots/ReaderParchment.png"><img src="screenshots/ReaderParchment.png" width="242" alt="Dracula, chapter XII in Readium with the parchment theme" /></a>
</p>

### Find books and build a smart shelf

Open **Discover → Tags & filters**. Search authors, series, genres, narrators, publishers, languages, moods or tags. Combine one choice per category with up to ten tags and a format. Sort by title, author, series order, date added, publication date or page count.

Use **Exclude** to hide up to ten values across categories. For example, include a favorite author and exclude the series you have already finished. Choose **Ranges** to narrow results by publication year, page count, file size or age rating. Enter either end or both, then choose **Apply ranges**. Both ends count. Books without a value for a requested range stay out of the results. Size is measured in MiB. For grouped tracks, standalone libraries use the combined size.

[Desktop range filters](screenshots/Ranges.png) · [Phone range filters](screenshots/RangesPhone.png)

Choose **Save smart shelf** to keep these filters. A saved shelf follows catalog changes. The search box and current sort only affect the view. Open the shelf from the library menu and choose **Edit filters** to preview a change. **Cancel edit** discards it. **Update shelf** keeps the same shelf ID, including any Kobo subscription. If you sync that shelf, its membership changes on the next device sync.

[![Editing a smart shelf with an author, a series and a tag](screenshots/SmartShelf.png)](screenshots/SmartShelf.png)

[Phone layout](screenshots/SmartShelfPhone.png) · [Searching within a filter](screenshots/DiscoverFilters.png)

### Browse people

Open **Discover → People** to find authors, narrators, editors, translators, illustrators, cover artists and comic artists. Search by name or label and narrow the list by library or role. From a book, choose **View contributors** to start with its credits. Open a profile to see the other works you can access. A person who wrote and narrated the same book gets both credits and one entry for the book.

Open **Edit catalog metadata → Contributor credits** to edit names on an ebook or audiobook. Enter one person per line. You can protect each role separately. **Fill empty credits from file** reads an EPUB or the tracks of an audiobook again. It leaves filled and protected roles alone. Review the names before saving. PDF credits can be entered manually.

EPUB and Calibre OPF imports read creator and contributor roles, including EPUB 3 refinements. A person can hold several roles. Audio imports read explicit editor, translator, illustrator and cover artist tags and combine names in track order. Catalog edits leave the original files unchanged.

Choose **Save smart shelf** on a profile to follow that person. The shelf keeps your library and role choices. For example, select **Narrators** first to collect a writer’s performances, including new recordings added later.

[Browse people on desktop](screenshots/People.png) · [A contributor’s books on a phone](screenshots/PeoplePhone.png)

Enve groups matching names by default. If two people share a name, an administrator can choose **Separate credits**, select specific roles on the current page and give that person a short label. Readers who can access those credits will see the label. Reuse the label to add other credits or leave it blank to return selected credits to the original profile. This leaves book metadata and files unchanged.

### Find missing volumes

Open **Discover → Series**. Search by series name and choose **Only series with gaps**. You can check all accessible libraries together or choose one library and one format. For example, choose **EPUB** to find volumes you have only as audiobooks.

[![Searching series and checking coverage](screenshots/SeriesList.png)](screenshots/SeriesList.png)

Open a series to see its numbered volumes. Each volume groups the editions you can access. A print and audio edition of volume 3 count once. Select an edition to open its book page. If you have request permission, **Find in requests** fills in a search for the missing volume. Review the match and choose whether to request it.

[Desktop volume list](screenshots/SeriesVolumes.png) · [Phone search](screenshots/SeriesListPhone.png) · [Phone volume list](screenshots/SeriesVolumesPhone.png)

If unrelated series share a name, open the series and choose **Separate series** as an administrator. Select up to 50 editions on the current page, enter a label and review the change. A label is visible to readers of those books. Use the same label to add more editions or leave it blank to return them to the original group. Changing a book’s series name clears its assignment.

[Two series with different missing volumes](screenshots/SeriesGroups.png) · [Phone volume list for one group](screenshots/SeriesGroupsPhone.png)

Standalone Enve calculates gaps, orders comic issues and serves series audio feeds within each group. **Save smart shelf** follows the selected group, library and format. An ordinary series name filter still finds all groups. New books start in the original group. Labels stay in Enve’s database. To fix catalog information, edit **Series**, **Volume number** and **Books in series** in **Edit catalog metadata**.

- When editions have positive whole numbers and their reported series lengths agree, Enve checks from volume 1 through that length.
- Without a reliable length, Enve reports only gaps between known whole numbers. Extras and unnumbered books remain visible. Check the numbering before requesting anything.
- For series with over 200 matching editions, Enve checks internal gaps only. It limits gap estimates to volumes 1–10,000 and reads up to 5,000 matching editions per request. Narrow the search, library or format if you exceed that limit.

### Table view and bulk metadata

Choose **Discover → Table** to see one row per edition. **Covers** groups related editions. Open **Columns** to show fields such as narrator, publisher and language. Select a sortable heading to reverse the order. On smaller screens, scroll sideways to see more columns.

![Discover in table view](screenshots/CatalogTable.png)

Administrators can grant **Edit metadata in bulk** under **Libraries → Administration → Accounts**. This permission is separate from single-book editing. Catalog changes affect everyone with access to the edition. Standalone edits leave the original media unchanged.

1. Select individual editions or check the column heading to select a page. You can select up to 50 editions across pages. Changing filters, switching to covers or leaving the catalog clears the selection.
2. Choose **Edit metadata**. Enter one list item per line to add, remove or replace authors, genres, moods or tags. You can also set or clear shared fields such as publisher and language. Leave other fields on **Keep as is**.
3. Choose **Review changes**. Compare the old and new values and check which fields are locked. Confirm any loss of existing values before applying.
4. Check **Results** for each edition. Enve reads the records back and keeps editions needing attention selected. Review them before retrying. Each edition saves separately and there is no batch undo.

![Reviewing changes before saving](screenshots/BulkReview.png)

[Table on a phone](screenshots/CatalogTablePhone.png) · [Review on a phone](screenshots/BulkReviewPhone.png)

### Export the catalog

In **Discover → Table**, choose **Export** to include all books matching the current view, filters and sort. The export reads every matching page. You can also check books on several pages and choose **Export selection**. Library, collection and smart shelf access applies.

Choose **CSV** for a spreadsheet or **JSON** to preserve structured values and file references. **Visible columns** follows the table order and separates series name and volume. **My reading data** adds your own status, rating, finished dates, exact saved positions, and reading and listening sessions. **Collection context** includes your accessible collection memberships and the active smart shelf. Both options start off.

**Preview** shows the book count and file size. If the results change, Enve asks for a new preview before it downloads the file. An export can include up to 5,000 filtered books or 50 selected books, with a 16 MiB file limit. Choose narrower filters when needed. Use JSON for migration tools that need exact types. Numeric book and file IDs identify records on the server that produced the export.

[Desktop export](screenshots/CatalogExport.png) · [Phone-width export](screenshots/CatalogExportPhone.png)

For a portable resume backup, choose **JSON**, **My reading data**, and **Verify files for exact locations**. File verification requires download access. Enve streams SHA-256 fingerprints for files behind saved positions, including the ordered tracks of an audiobook. The export includes fingerprints and position data. The source media stays in place. Each verification pass can check up to 500 files or tracks, 2 GiB per file and 8 GiB total. Narrow the selection for larger exports. The preview shows how many positions have a source fingerprint.

### Import your reading data and collections

Export the source library as **JSON** with **Full catalog schema** and **My reading data** selected. In the destination library, scan the books first. Open **Discover → Table → Import reading data**, choose the destination library and file, then select **Preview**.

Enve suggests automatic matches when a valid ISBN or another edition identifier identifies one book of a compatible format. Title and author matches need your review. The preview lists unmatched books separately and lets you skip any suggested match. Choose at most one source row for each destination book.

Import fills missing reading statuses and ratings, adds finish dates and imports reading and listening sessions when a single destination file has the matching format. The imported data belongs to the signed-in account. Use **Previous imports → Undo** to reverse the import while keeping changes you made afterward. This workflow takes an Enve JSON export up to 16 MiB or 5,000 source rows. Standalone Enve checks title, author and identifiers in pages of 200 and retains up to 20,000 relevant candidates per batch. It shows up to twelve choices for an ambiguous row. Verified file fingerprints can take you directly to the right edition. The optional Grimmory connection still limits title and identifier matching to 20,000 destination books.

When the export includes file fingerprints, Enve checks the chosen destination files again when you apply the import. Matching EPUB or page-based files keep their exact Readium location, page and independent narration timestamp. Audiobooks must match the full ordered track list and durations. Existing destination positions and explicit resets stay in place. The import report counts any positions it could not carry.

To carry highlights and bookmarks, turn on **Highlights and bookmarks** in a JSON export. With file verification, Enve restores ebook or PDF highlight locations, bookmarks for ebooks, comics and audio for matching copies. If a highlight’s file differs, Enve keeps the quote and note in Notebook when the destination has a compatible format. Use **Find passage** to reattach a quote in a compatible EPUB. The report lists skipped bookmarks and highlights kept for reattachment. Exports include up to 10,000 active marks.

[Desktop import](screenshots/CatalogImport.png) · [Phone-width import](screenshots/CatalogImportPhone.png) · [Resume export](screenshots/PositionMigrationExport.png) · [Resume import](screenshots/PositionMigrationPhone.png)

[Highlight and bookmark export](screenshots/MarkMigrationExport.png) · [Phone-width mark import](screenshots/MarkMigrationPhone.png) · [Notebook reattachment](screenshots/MarkMigrationNotebook.png)

To carry collection memberships, include **Collection context** in a JSON export. In the import preview under **Collections**, choose a private collection you own or **New private collection**. On a standalone server, **Create private copies** proposes names for all remaining lists. Review the names, leave unwanted lists on **Skip**, then import. Only lists with selected books are created. Several sources can share an existing private destination. Existing members stay in place. Public collections and the Kobo sync collection are excluded.

**Undo** removes a new private collection if it still contains exactly the imported books and hasn’t been edited or used for a hosted feed. A later edit protects the collection even if you change its name back.

If a connection drops, use **Previous imports → Retry collection work**. The result lists any additions Enve could not confirm. Undo removes confirmed additions only if the destination still has the expected membership and has had no later edits through Enve.

[Collection mapping on desktop](screenshots/CollectionMigration.png) · [Collection mapping on a phone](screenshots/CollectionMigrationPhone.png)

### Bring private shelves and statuses from Calibre-Web Automated

Use the [catalog metadata import](#import-calibre-metadata) separately for shared details. For reading history, start with a standalone Enve account and the books already indexed. A trusted administrator with access to the backups can create a private export for one reader at a time.

1. Make consistent, offline SQLite backups of `app.db` and the corresponding Calibre library’s `metadata.db`. Keep them outside the repository. Use complete backups without pending journals. Book numbers can refer to entirely different titles in another library, so verify the pair before converting.
2. From the Enve Library directory with dependencies installed, run the command below. Replace `Avery` with the exact case-sensitive source username. The final argument must be a new directory.

```sh
node tools/calibre-history.mjs /backup/app.db /backup/metadata.db Avery /private/avery-history
```

3. Check the counts and skipped records. Keep the JSON files private. Sign in to the intended destination reader’s account and choose **Discover → Table → Import reading data → Calibre-Web Automated**. Select the converted JSON file. The databases stay offline.
4. Review titles, editions and source statuses. Map each shelf to a private collection, create a private copy or skip it. Import files in number order, reusing the same destination collections for shelves that span files. Each file has its own **Previous imports → Undo** action. Undo later batches first.

The converter carries unread, reading and finished states and private shelf membership. It skips public, Kobo-sync and rule-based shelves. It leaves out accounts, credentials, ratings, shelf order, exact positions and session history. The last time a status changed is not necessarily a finish date. Existing Enve statuses stay in place. Conflicting duplicate statuses are omitted.

For books marked **Reading** with only one EPUB and no other formats, the converter can also bring over the reader’s Kobo bookmark percentage and its UTC timestamp. Preview labels this as approximate. Enve requires download permission to check the destination EPUB’s byte count and keeps any existing progress. A matching size does not prove the files are identical. Skip uncertain edition matches. Missing, conflicting or invalid bookmarks leave the status and shelves available for import. The converter never copies device location strings.

Each run supports up to 100,000 books, 200 private shelves, 100 shelves per book and 200,000 memberships. The converter splits output at 5,000 books, 5,000 memberships or 15 MiB of book data per file. It does not change the source databases.

### Read metadata from mounted folders

After scanning a library, an administrator can open **Discover → Table → Import catalog metadata → Metadata files in scanned folders**. Choose Audiobookshelf or Calibre and select **Check folders**. Enve reads `metadata.json` (up to 2 MiB) or `metadata.opf` (up to 1 MiB) beside each indexed edition on the server. For a grouped multi-disc audiobook, put the metadata in the album folder.

Review up to 50 editions at a time. A suggestion always points to the edition in that folder. If several books share one folder, choose only the editions described by the file. All fields start unchecked. Enve respects locks and rechecks the source when you preview and apply. Apply or clear your selections before changing pages. You can [review undo](#undo-a-metadata-import) for recent standalone imports.

This option skips books directly at a configured root, links, excluded folders, unreadable files and changed recordings. For managed uploads, use the individual file or browser folder options below.

### Import Audiobookshelf metadata files

Scan or upload the ebooks and audiobooks first. In **Discover → Table → Import catalog metadata**, choose the destination library and **Audiobookshelf metadata (metadata.json)**. Choose individual JSON files or a folder. Folder selection reads only files named `metadata.json`. No running Audiobookshelf server or backup is required.

Confirm suggested editions, choose fields and preview the changes. Nothing is selected by default in the field picker. Enve can bring over titles, subtitles, descriptions, authors, narrators, genres, tags, publishers, languages, complete publication dates, ISBNs, ASINs and the first series with a numeric sequence. A year alone helps match editions. The browser leaves chapters, playback history, paths and media files out of the request. Use the separate progress import for listening positions.

### Import a Calibre catalog backup

If you have a Calibre library without individual OPF files, use its `metadata.db` backup. Scan or upload the books to Enve first. The converter reads shared catalog details from a local copy and leaves your files in place.

1. Close Calibre and make a complete offline backup. Use a copy without pending SQLite journals. Keep the backup and output outside the repository.
2. From the Enve Library project directory, run the following command with your backup path and a new output directory.

```sh
node tools/calibre-catalog.mjs /backup/metadata.db /private/calibre-catalog
```

3. Check the book and skipped title counts. Review descriptions for personal notes before sharing them. The converter accepts up to 100,000 books and writes numbered JSON files with up to 5,000 books each.
4. On a standalone server, open **Discover → Table → Import catalog metadata → Calibre catalog (JSON)**. Choose one numbered file, match editions and select up to 50 at a time. Fields start unchecked. Preview **Fill empty fields** before applying changes. Repeat for the remaining batches and files. [Review undo](#undo-a-metadata-import) is available for completed batches.

The converter reads titles, ordered authors, tags, publisher, series and volume number, language, publication date, available page counts, plain text descriptions and supported identifiers. Formats help match editions. It skips paths, media, artwork, custom columns, ratings and annotations. Use [Calibre-Web Automated reading history](#bring-private-shelves-and-statuses-from-calibre-web-automated) separately for private shelves and statuses.

### Import Calibre metadata

Scan or upload the books first. In **Discover → Table → Import catalog metadata**, select the destination library and choose **Calibre metadata (.opf)**. Select individual OPF files or a Calibre library folder. Folder selection reads only files named `metadata.opf`. If your folders lack these files, see [Calibre’s metadata backup command](https://manual.calibre-ebook.com/generated/en/calibredb.html#backup-metadata).

Choose **Match export**. Review suggested editions, then select up to 50 books and choose the fields to copy. All fields start unchecked. Try **Fill empty fields** first. Shared edits are visible to everyone with access. Protected fields stay locked.

- Enve can bring in titles, authors, narrators, editors, translators, illustrators, cover artists, tags, series and series numbers, publishers, descriptions, languages, publication dates and supported edition identifiers. Calibre subjects become searchable tags.
- The browser sends catalog fields for matching and review. It leaves out Calibre annotations, ratings, custom columns, file paths, covers and media. Check descriptions for any personal notes before selecting files.
- Select up to 500 UTF-8 files at once, each up to 1 MiB and together up to 8 MiB. Choose a smaller subfolder if necessary. A file error stops the batch before changes are written.
- This standalone workflow also works with compatible OPF files from Calibre-Web Automated. It does not read a Calibre database or import accounts, shelves or progress.

### Move series and contributor labels

If you separated two authors or series with the same name, you can carry those labels to another standalone Enve Library.

1. In **Discover → Table → Export**, choose **Structured (JSON)**, **Full catalog schema** and **Series and contributor labels**. Preview and download the file.
2. Add the books to the destination first. If names or roles differ, review and import the shared metadata before the labels.
3. As an administrator, open **Import catalog metadata**, match the JSON export to the destination editions, then select **Series and contributor labels**. Selecting labels clears the other fields for this review.
4. Review up to 50 editions. **Fill empty fields** keeps existing labels. **Replace with export values** requires confirmation when a label would change. Use **All** to see unmatched names or roles. Enve skips these assignments and leaves unlabeled source entries alone.

Only matching series names and matching contributor names in the same role receive labels. Label changes affect everyone who can see the book. They leave the media files, credited names and reading history alone. Export the destination labels before replacing them.

### Import shared catalog metadata

Export **JSON** with **Full catalog schema** and scan the destination books before starting. In **Discover → Table → Import catalog metadata**, choose a library and match the export. Access requires **Edit metadata in bulk**. Choose up to 50 editions per batch. Review title-and-author suggestions before including them.

Choose the fields to copy. **Fill empty fields** is the default. **Replace with export values** also updates populated fields and asks for confirmation before applying. Enve reads back the saved catalog values and keeps locked fields. This workflow imports authors, genres, tags, moods, publisher, series name and length, language, publication date and age or content rating. Empty values in the export leave catalog fields in place.

Standalone imports also offer title, subtitle, description, series number, page count, narrators, ISBNs, Open Library ID, Apple Books ID, Audible ASIN and Google Books ID when the source provides usable values. These fields start unchecked. Select only the ones you want to change.

Shared edits affect everyone with access to an edition. Standalone edits can also update sidecar files when an administrator enables that option. Editing an edition’s matching fields can prevent undo of an earlier reading-data import. Export the destination metadata first if you want a record of the original values.

Use **Previous runs → Resume** after an interruption. Enve reads back writes whose result it missed and checks the reviewed values again before processing queued editions. Match and review again before retrying a failed or changed edition.

[Desktop review](screenshots/MetadataImport.png) · [Phone-width review](screenshots/MetadataImportPhone.png)

### Undo a metadata import

On a standalone server, choose **Review undo** in the results or open **Discover → Table → Import catalog metadata → Previous runs**. The importer can undo a completed batch once while it is among their 30 most recent imports. Finish interrupted runs first. Only imports made after this feature was installed have recovery records.

Compare the current and original values. Enve restores fields that still match the imported values. Locked fields, later changes and unavailable or replaced editions are left alone. If the preview goes stale, review it again. Confirming a restore closes undo for the whole batch, including any skipped fields. The result stays in Previous runs. If an edition is temporarily disconnected, reconnect it before confirming.

For new cover imports, Enve saves the previous custom image in the server database until undo or expiry. Restoring it brings back the exact image. If the edition had no custom image, undo reveals the current folder or embedded image, or leaves the edition without a cover. Cover editing permission is required.

Administrators can undo their own series and contributor label imports while the series or credited person and role still match. Undo can remove a newly assigned label or return the previous one.

Undo follows the server’s sidecar settings. Manual edits and linked-server imports have no import undo.

### Move your ebooks and audiobooks

Start with one EPUB, one single-file audiobook and one recording split across tracks. Include a title you own in both formats. Keep the old server and an independent backup until you’ve checked the move.

1. Create a private destination for the trial. [Scan existing folders read-only](#scan-an-existing-collection) to leave the files where they are, or copy selected editions from [Audiobookshelf](#copy-audiobookshelf-media), [Grimmory or another Enve Library](#move-from-grimmory-or-another-enve-library) into managed storage.
2. [Review matches](#review-possible-duplicates-before-copying) and check the track order, chapters and edition counts. A source title may produce separate ebook and audiobook entries. Check the destination reader list before sharing.
3. Import [catalog metadata](#import-shared-catalog-metadata) separately. Each reader should sign in and review [their own history and collections](#import-your-reading-data-and-collections). Check unsupported items, bookmarks and private notes individually. Grimmory file transfers leave personal history on the source.
4. Open the ebook at a known passage and play the audiobook across a track boundary. Restart Enve and check that reading and listening resume independently. For a managed copy, also check that downloads still work with the import source disconnected. Read-only scans continue to need their original folders.
5. [Back up and rehearse a restore](#back-up-and-restore-a-standalone-server). Once the trial checks out, use [background transfers](#run-a-transfer-in-the-background) for larger groups. Reconcile missing, skipped and review items before retiring any source.

### Check the whole library

In **Administration → Migration**, choose a source and destination, preview them and select **Check whole library**. Run it before a move and again after the transfer queue finishes. Keep the tab open and pause edits and imports on both servers. Enve compares two passes through the preview pages, up to 100,000 editions. A mismatch stops the check. The passes are separate reads, so changes after a page’s final read can still go unnoticed.

Compare ebooks and audiobooks separately. Search by title or author, filter by kind and status, then choose **Open edition** to inspect a fresh preview. A hidden copy needs restoring. **Scanned folder** means Enve still depends on that folder for the media. Keep the folder mounted and backed up. For Audiobookshelf, **Titles with extra files** lists unsupported or incomplete supplements, excluded tracks and additional media outside the transfer, counted once per title. Save these separately. This count depends on the source inventory and excludes ordinary artwork and sidecars.

For a storage check, select **Verify destination files** before starting. During the second pass Enve reads the current managed ebook or every audiobook track, including hidden copies, retained conversion sources and originals saved before file edits, and compares SHA-256 checksums with its own catalog. This can take time. Enve limits each verification page to 30 minutes. A proxy may stop the request sooner. The check doesn’t download the original media again or compare it with the current source bytes.

Choose **Failed file verification** under **Status** to find affected editions. For missing or unavailable files, check that storage is mounted and readable. If files changed while Enve was reading, pause other work and repeat. For damaged files, preserve the source and restore from a known good backup. Run the check again before switching. Verification never repairs or deletes files.

**Download JSON report** includes all titles and hidden copy details, even when filters are active. Author search data, source item IDs and revision tokens stay out of the download. Keep it private. A visible copy record does not verify file integrity, reading progress or reader access. Test playback, reading and resume with each account before retiring the old server.

### Create a smart shelf with grouped rules

Open the library menu and choose **New smart shelf**. Choose ebooks, audiobooks or both. Leave libraries unchecked to follow all your assigned libraries. Use **Add value** for alternative spellings and **Add group** to combine sets of conditions. Choose whether all groups must match or any one is enough. **Preview matches** shows the count and up to five titles. Save the shelf and return through **Edit filters** to change it.

For example, this definition shows the 20 newest unfinished ebooks and audiobooks by either author. A saved limit applies before you search within the shelf.

```json
{
  "match": "all",
  "groups": [
    {"match": "all", "rules": [
      {"field": "author", "op": "is", "value": ["Avery Lane", "Morgan Lee"]},
      {"field": "watched", "op": "is", "value": false}
    ]}
  ],
  "sort": {"field": "added_at", "order": "desc"},
  "limit": 20
}
```

Rules support title, author, narrator, series, genre, tag, language, year, type, finished status (`watched`) and `in_progress`. Use `media_scope` of `ebook` or `audiobook` to restrict formats, and `library_ids` to select libraries. This editor and saved shelves work with the optional Silo routes disabled.

### Review player sign-ins

When either compatibility service is enabled, open **Libraries → Player sign-ins**. Each row shows which connection the player used. The player supplies its own name and may include a platform. **Last refreshed** shows when Enve issued credentials. **Last seen** shows authenticated Silo requests, updated at most once a minute. Neither time measures listening activity. Older sign-ins may lack a name or sign-in date.

Select **Sign out** on one player and confirm. Its current credentials and stream links stop working for new requests. Other players stay connected. Downloaded files remain on the device. A player with a saved password can sign in again.

With `player-sessions-v1`, a native Enve sign-in can list the account's active connections across enabled adapters at `GET /api/v1/enve/player-sessions?page=0&itemsPerPage=10`. Use `DELETE /api/v1/enve/player-sessions/{id}` to end one. Each adapter's own session API lists only its protocol. These lists omit IP addresses.

### Browse and download with a Silo client

Set `ENVE_SILO_CLIENTS=1` and restart the standalone server. Enter the Enve Library base URL and your local username and password in a Silo v2 client. Select your profile. Each assigned library shows separate ebook and audiobook entries when it contains those formats. Enve serves the files directly. You don't need a Silo server.

With `silo-sessions-v2`, discover local password sign-in through `GET /api/v2/auth/providers`. The Silo OAuth handshake is unavailable. At login, clients may send `X-Silo-Device-Name`, `X-Silo-Device-Id` and `X-Silo-Device-Platform`. These labels do not grant access.

Use an authenticated request before or after profile selection to check `GET /api/v2/auth/sessions/capabilities`. List your sign-ins with `GET /api/v2/auth/sessions?limit=50` and pass `page.next_cursor` as `cursor` for the next page. Pages hold up to 200 entries. The response includes `current_session` even when your sign-in falls outside the page. Use the same sign-in for subsequent pages. End a session through `DELETE /api/v2/auth/sessions/{id}` or [Player sign-ins](#review-player-sign-ins).

A catalog cover link survives a token refresh or server restart until its original expiry. Fetch the catalog again to renew expired links. Signing out revokes outstanding links.

Browse EPUB, PDF and audiobook titles, search by title or tag, filter by contributors and series, and open a book to see its editions or audio tracks. Downloads and inline ebook access require download permission. Interrupted downloads can resume with HTTP byte ranges. Refresh the item if the file has changed. Cover links expire with the current access token.

For audiobooks, the Silo v3 playback protocol streams the original recording when the client supports its container and codec. With FFmpeg available, servers advertising `silo-audio-hls-v3` can convert incompatible tracks to seekable stereo AAC. The client must support HLS with MPEG-TS segments. Each playlist covers one track. Listening progress includes the time in earlier tracks. This works with the Audiobookshelf routes disabled.

On servers advertising `silo-audio-adaptive-v3`, the HLS player can switch between 64, 96 and 128 kbps AAC at segment boundaries. Send `quality_preference` of `64k`, `96k` or `128k` to request one rate. Leave it on `auto` to prefer the original file when supported. Set `bandwidth_cap_kbps` to filter the choices by estimated network cost. The HLS estimates include transport overhead, so a 150 kbps cap permits the 64 and 96 kbps streams. Actual network use varies. If no stream fits, playback returns `bitrate_policy_unavailable`.

The server checks library access before serving each track and segment. Stream links expire after 36 hours and stop working when you end playback, sign out or restart the server. Resume positions survive a restart.

Server-managed sessions share Enve's listening position and history. Clients that manage progress themselves can submit the whole book's position through `POST /api/v2/sync/progress`. Include `updated_at` on offline updates so an older sample cannot overwrite a newer position or undo a reset. `GET /api/v2/progress` returns listening positions for the selected profile.

To rebuild a local listening history after time offline, check `GET /api/v2/sync/progress/capabilities`. When allowed, send a fresh UUID as `request_id` and an optional `limit` of 1–200 to `POST /api/v2/sync/progress/snapshots`. Follow the returned `Location` with `?cursor=<next_cursor>`. Each page reflects the same instant, even as playback continues. Replace the profile’s cached listening positions only after receiving `complete: true` and checking the item count. The completion token is a receipt. Ebook positions stay separate.

Retry creation with the same request ID and limit if the response is lost. Each account can hold two snapshots for 15 minutes. After expiry or an access change, discard partial results and start again with a new UUID.

Ebook clients can read and update `/api/v2/ebooks/{content_id}/progress` with the current `file_id`, a progress fraction, an `updated_at` timestamp and a location. Use a JSON Readium locator string for an exact EPUB position, `fraction:0.350000` for a percentage or `page:5` for a one-based PDF page. Reading and narration keep separate timestamps. A percentage update at the same position preserves the existing exact location.

Bookmarks, highlights and notes use `/api/v2/ebooks/{content_id}/annotations`. Reuse the same ID when retrying a create. Send the latest `etag` in `If-Match` when editing or deleting. A 412 response means the mark changed, so fetch it again before editing. Highlights and notes appear in Notebook and can be restored from its trash. Percentage-only EPUB bookmarks use an approximate position in the reading order.

Use `GET /api/v2/collections` for your personal lists. Manual collections created here appear in Enve Library. Adding books and reordering the playlist updates both views. Silo shows each book once, in the order it first appears. Reordering preserves repeated entries in the native playlist. Removing a book from the collection removes all its entries.

Smart shelves saved in Enve Library appear in the same list as private smart collections. Edit advanced shelves from either interface. Shelves saved with Enve’s standard filters stay read-only to Silo clients so an edit cannot discard native rules. The next request reflects changes to matching books, custom fields and library access. Silo clients can reorder smart and manual collections together. Individual smart shelf members follow the rules automatically. Servers advertising `silo-smart-shelves-v2` accept the returned `smart-…` ID in collection and catalog requests.

With `silo-smart-queries-v2`, send a `query_definition` and an optional preview `limit` (1–100) to `POST /api/v2/collections/preview`. Save it with `POST /api/v2/collections` using `collection_type` of `smart`, a name and the same definition. PATCH or DELETE the returned collection URL. Include the current `revision` on edits to detect conflicts. Membership is automatic. Smart collections remain private.

To feature a private collection in your own library tab, set `include_in_server_collections` to true. Other accounts still cannot see it. Publish a collection through Enve Library to share it with readers who have access to the books. Silo clients see those shared lists as read-only, split by library and format. If a collection includes hidden or unsupported books, manage it in Enve Library.

The Silo routes are disabled by default. The server accepts Readium locations and does not process EPUB CFI. Clients that require CFI to send highlights, including the current iOS Silo adapter, cannot sync those highlights here. Choose the native Enve Library connection in Enve Book Player for Readium and clubs.

### Connect an Audiobookshelf client

Set `ENVE_ABS_CLIENTS=1` and restart a standalone Enve Library server. In a compatible client, enter the Enve server’s base address and your local Enve username and password. Enve serves its own library and listening data. No source server or migration key is required. Enve Book Player continues to use the native `/api/v1` connection.

Use [Player sign-ins](#review-player-sign-ins) to review and sign out Audiobookshelf-compatible players.

The adapter is off by default. Check for `audiobookshelf-clients-v1` on `GET /api/v1/enve`. The compatibility routes below start at the site root. The version in `/status` identifies the API dialect. This is a subset tested with `aioaudiobookshelf` 0.2.2.

| Workflow | Routes and limits |
| --- | --- |
| Session | GET `/ping` and `/status`. POST `/login`, `/api/authorize`, `/auth/refresh` and `/logout`. GET `/api/me`. Use the returned bearer token and rotate with the `x-refresh-token` header. |
| E-reader delivery | With `audiobookshelf-ereaders-v1`, POST `/api/me/ereader-devices` to replace your personal device list and POST `/api/emails/send-ebook-to-device` to send an ebook to a saved device. See [Book delivery](#book-delivery). |
| Player sign-ins | With `audiobookshelf-sessions-v1`, GET `/api/me/sessions` with zero-based `page` and `itemsPerPage` (1–200, default 10). DELETE `/api/me/sessions/{id}` to revoke one of your player sessions. Use the native [Player sign-ins](#review-player-sign-ins) endpoint to review both types of player. |
| Browse | GET `/api/libraries` and `/api/libraries/{id}` with optional `/items`, `/search?q=…`, `/filterdata` or `/personalized`. Pages start at zero and return up to 200 items. GET `/api/items/{id}` or POST `/api/items/batch/get` with up to 50 IDs. |
| Directories | With `audiobookshelf-directory-v1`, GET `/api/libraries/{id}/authors`, `/narrators` or `/series` under the same library. GET `/api/authors/{id}?include=items,series` or `/api/series/{id}?include=progress`. Search returns matching books, authors, narrators, series, tags and genres. Series previews include up to ten volumes in sequence within a shared 16 MiB budget. For longer series, page through items filtered by series ID. |
| Filters | Use `filter=group.value` on items or series. Encode the value with Base64 and URL escaping. Groups include authors, narrators, series, genres, tags, languages, publishers and progress. Progress accepts `not-started`, `in-progress`, `finished` and `not-finished`. Series retain all visible volumes. Finished and unstarted require every volume to match. |
| Playlists | GET `/api/playlists`, `/api/playlists/{id}` and `/api/libraries/{id}/playlists?limit=25&page=0`. Each owned collection appears separately in each library containing supported books. Up to 200 lists, 20,000 entries and 16 MiB per response. |
| Edit playlists | With `audiobookshelf-playlist-write-v1`, POST `/api/playlists` with a name, libraryId and optional items. PATCH or DELETE `/api/playlists/{id}`. POST `/item`, `/batch/add` or `/batch/remove` under that ID. DELETE `/item/{libraryItemId}` removes one occurrence. POST `/api/playlists/collection/{id}` copies the selected library’s entries. |
| Media | GET or HEAD `/api/items/{id}/cover`, `/ebook`, `/file/{ino}`, `/file/{ino}/download` or `/download` under the same item. Download ebooks and single recordings directly. Use the individual file links for multi-track recordings. Ebook access and explicit downloads require download permission. |
| Playback | POST `/api/items/{id}/play`, GET `/api/session/{id}`, POST `/api/session/{id}/sync` and `/close`. Use seconds across the whole recording. Reopen a session on a 409 position conflict. POST `/api/session/local` or `/api/session/local-all` with up to 100 offline sessions. Older listening history can be counted without replacing newer progress. |
| Listening history | With `audiobookshelf-history-v1`, GET `/api/me/listening-sessions` or `/api/me/item/listening-sessions/{id}`. Set `itemsPerPage` from 1 to 200 and `page` from zero. The default is ten sessions, newest first. |
| Listening statistics | GET `/api/me/listening-stats` for totals by book, day and weekday plus the ten latest sessions. GET `/api/me/stats/year/{year}` for finishes, listening time, top authors and genres, favorite narrator and busiest month. Years range from 2000 to 9999. Months start at zero. |
| HLS conversion | With `audiobookshelf-hls-v1`, send `forceTranscode: true` or a nonempty `supportedMimeTypes` list that excludes a source format. A converted session has `playMethod: 2` and one AAC stream at `/hls/{sessionId}/output.m3u8`. `forceDirectPlay: true` takes precedence. An omitted or empty list defaults to direct playback. |
| Home | With `audiobookshelf-home-v1`, GET `/api/libraries/{id}/personalized`. Shelves include Continue Listening, Continue Reading, Continue Series, Recently Added, Recent Series, Discover, Listen Again, Read Again and Newest Authors. Empty shelves are omitted. |
| Resume | GET `/api/me/items-in-progress` and `/api/me/progress`. GET, PATCH or DELETE `/api/me/progress/{id}` for one audiobook. GET and PATCH support EPUB and PDF percentages and exact CBZ and CBR pages. Readium locations and exact PDF pages stay in Enve. |
| Batch progress | With `audiobookshelf-batch-progress-v1`, PATCH `/api/me/progress/batch/update` with a JSON array of 1 to 200 changes, up to 1 MiB. Each entry takes a `libraryItemId` and the same fields as an individual update. The response lists `results` in request order with each ID, `success` and a numeric `status` on failure. |
| Hide and restore | GET `/api/me/progress/{id}/remove-from-continue-listening` to hide an audiobook from Continue Listening or, with `audiobookshelf-reading-visibility-v1`, an ebook or comic from Continue Reading. The full in-progress list still includes hidden books. Changing the position restores the title. PATCH the progress with `{"hideFromContinueListening":false}` to restore it immediately. GET `/api/me/series/{id}/remove-from-continue-listening` or `/readd-to-continue-listening` on the same series to control next-volume suggestions. |
| Bookmarks | GET `/api/me/bookmarks` or `/api/me/bookmarks/{id}`. POST or PATCH `/api/me/item/{id}/bookmark` with time and title. DELETE `/api/me/item/{id}/bookmark/{time}`. |

With `audiobookshelf-account-pages-v1`, clients can page through `/api/me/progress`, `/api/me/bookmarks` and `/api/me/items-in-progress`. Start with `?limit=200&page=0` and increment `page` until you reach `total`. Each response includes `limit`, `page` and `total`. Page sizes range from 1 to 200. Reading and listening positions share one list, newest first. Bookmarks are newest first by insertion order.

Login and `/api/me` include up to 50,000 positions and 10,000 audio bookmarks. When more exist, the user object includes `mediaProgressTotal` or `bookmarksTotal`. Fetch the remaining records through the paged endpoints. Without paging, the progress and bookmark routes use the same limits and the active list returns up to 25 books.

To mark a selection or series finished, send one entry per volume, such as `[{"libraryItemId":"12","isFinished":true},{"libraryItemId":"13","isFinished":true}]`. Send finish changes separately from ebook percentages. Marking an ebook finished preserves its page or Readium location. Clearing that flag returns a partly read book to Reading. Marking an audiobook finished moves playback to the end, and clearing completion returns it to the beginning. Each entry saves independently. Check the results before retrying failed entries.

Continue Series suggests an unfinished volume in the same format as a completed book. Active ebook and audiobook editions keep independent progress. Hiding a book affects the Continue Listening shelf for that account. The book remains in the full list of items in progress.

Listening reports use UTC and count only the signed-in reader’s audiobook sessions with positive elapsed time in accessible libraries. The same reports include imported activity. New playback sessions retain offsets in seconds. For older sessions Enve estimates offsets from recorded percentages when available. History and statistics omit book descriptions and have a 16 MiB response budget. For accounts above 20,000 listened titles or 36,600 active days, use paged history instead of the combined statistics request.

Playlist edits change your private Enve collections. Reordering keeps repeated books and leaves entries from other libraries in place. Rename or delete a mixed collection in Enve. Shared collections, hosted feeds and lists containing inaccessible books are protected from edits. You can copy your own list’s visible entries for one library into a private collection. Removing the last entry hides the playlist from compatible clients and leaves an empty Enve collection. **Deleting a playlist deletes its underlying collection.** The books stay in your library.

Use HTTPS. Keep query strings out of proxy logs. Bearer access lasts one hour. For players that cannot send headers, media URLs also accept `?token=` with the issued access token for up to 36 hours, including after rotation. Sign out to revoke the session and its media links. Sign in again after 30 days.

HLS requires FFmpeg and FFprobe. The Docker image includes both. Pass the bearer header on every playlist and segment request, or supply the media token on the playlist URL. Enve includes that token in relative segment links when using URL authentication. Closing the session stops access. A converted recording uses the same chapters and whole-book playback position as the original.

Enve stages each requested source track locally before encoding its first segment. Large tracks and network mounts can delay startup. The staging cache allows 16 tracks within 8 GiB and removes idle copies after about 15 minutes. A track can be up to 3 GiB and 50 hours. One session can contain up to 20,000 segments. Enve converts up to two segments at a time into 48 kHz stereo AAC at 128 kb/s.

To save approximate reading progress, PATCH the ebook with `{"ebookProgress":0.375}` for 37.5% read. Include `lastUpdate` in Unix milliseconds for offline changes. Enve rejects stale updates with HTTP 409 and protects existing exact positions with HTTP 422. Enve ignores `ebookLocation` for EPUB and PDF. Reset reading positions through the native API.

With `audiobookshelf-comics-v1`, compatible clients can browse CBZ and CBR comics, add them to playlists and download the original archive with download permission. Comic pages start at one. For page two of a four-page comic, send `{"ebookLocation":"2","ebookProgress":0.25}`. The fraction is the number of pages before the current page divided by the page count. Enve accepts a number or a decimal string for the page and returns a string. A page outside the archive or a fraction that disagrees with the page returns HTTP 422. Clients that sort images differently may show a different page. CB7 remains available through Enve’s native reader.

Clients that require sockets, podcasts, administration or exact ebook position sync need additional support. Use the native reader for Readium locations. The compatibility routes never translate ebook percentages into listening progress.

### Move from Audiobookshelf

If you already have the files, scan or upload them first. If you only have access through a running Audiobookshelf server, [copy selected media into Enve](#copy-audiobookshelf-media). Use the backup or live import for separate reviews of personal history and shared metadata. The backup works while the old server is offline and does not contain your original media.

In Audiobookshelf, create a server backup and download the `.audiobookshelf` file. Scan your media into Enve Library first. Sign in as an Enve administrator and open **Discover → Table → Import reading data** and select **Audiobookshelf backup file** under **Import from**. Choose the destination library and enter the source Audiobookshelf username. Enter the exact source book library name to limit the import, or leave it blank to include all book libraries.

Review the matched editions. You can map collections and the selected reader’s book playlists to new or existing private collections. Choose a new private collection to preserve the order of selected books and repeated entries. Existing destinations receive each selected book once. Podcast episodes are excluded. The combined limit is 200 lists and 100 lists per book. Enve imports the selected Audiobookshelf account’s status, finish date, listening sessions and bookmarks into the signed-in Enve account. Listening positions and bookmarks require the same number of ordered audio tracks with matching formats, byte counts and approximately equal durations. The backup has no media fingerprints, so this check compares track characteristics. Existing positions stay in place. The result reports positions, bookmarks or sessions it could not carry.

Choose **Audiobookshelf backup file** in **Import catalog metadata** for a separate review of shared fields. The shared-field review reads catalog context. Enve reads the backup without restoring it and deletes its temporary files after conversion. The backup workflow accepts archives up to 512 MiB, SQLite data up to 384 MiB and up to 5,000 editions per conversion. This workflow was tested with Audiobookshelf 2.39.0. [Audiobookshelf server backups](https://audiobookshelf.org/docs/category/server-management/) · [Audiobookshelf 2.39.0](https://github.com/advplyr/audiobookshelf/releases/tag/v2.39.0)

[Desktop review](screenshots/AudiobookshelfBackup.png) · [Phone-width backup setup](screenshots/AudiobookshelfBackupPhone.png)

### Match Audiobookshelf ebooks and recordings separately

A title with both a supported primary ebook and an audiobook appears twice in the reading and metadata reviews. Search for **Ebook** or **Audiobook** to narrow the list. Confirm each destination independently. The 5,000-edition limit counts both rows. A shared cover can supply a square audiobook image and a separate book cover.

Listening sessions, bookmarks, playback position, narrator credits and playlist order stay with the audiobook. Ordinary collections can include both editions. For a live server or a backup, the review shows the ebook’s percentage as approximate. Enve can restore it when the source includes a timestamp and byte count, you have download permission, and a single destination file matches the format and size. Different editions can be the same size, so check the match before applying it. This check never places a bookmark or creates an exact Readium location. Existing positions and resets take priority.

Audiobookshelf supplies one finish flag and date for a title. Enve assigns them once, to the ebook when it has progress and the audio position is zero or missing, otherwise to the audiobook. When both have progress, review the proposed statuses before applying.

### Import Audiobookshelf in batches

In **Import reading data** or **Import catalog metadata**, choose a live server or backup. Set **Batch size** and preview batch **1**. The preview shows the range and total number of batches. Apply it, then repeat for each remaining number with the same account, library, filters and size. Reenter the live key or select the same backup each time. Use a fixed backup if the source library is changing.

Enve filters first, then sorts up to 50,000 matching titles by source ID. Each batch holds up to 2,500 titles or 50 with covers. Both editions of a mixed title stay together. The open dialog checks later batches against the previous list of matching IDs. Closing the dialog clears this check. It cannot detect edits to progress or metadata under an unchanged ID.

Each preview contains only that batch’s list entries. Skip playlist mappings during batch imports and [import each playlist separately](#import-one-audiobookshelf-playlist) to keep its order across batches. Media files transfer separately.

### Import one Audiobookshelf playlist

In **Import reading data**, choose **Audiobookshelf server** or **Audiobookshelf backup file**. Use the account that owns the playlist. Enter its exact name, including capitalization, in **Audiobookshelf playlist name**. Leave activity filtering off and batch size at **All**. Choose a specific library if the name occurs in multiple libraries.

The preview shows the available entries, including repeats, and reports unavailable and non-book entries skipped at the source. Review the destination matches and the selected entry count. For a title with both formats, Enve uses the audiobook. Standalone Enve Library suggests a new private collection name, which you can change before importing. A new collection preserves order and repeats. Adding to an existing collection in integration mode adds each book once.

You can import up to 5,000 available book entries per playlist. This workflow leaves reading status, progress, bookmarks and listening history alone. Use **Previous imports** to undo a new collection before editing it.

### Import listening history by date

In **Import reading data**, select an Audiobookshelf server or backup. Under **Listening sessions**, choose **Date range** to split a long history into smaller imports. Both dates are included. A session crossing midnight belongs to the UTC day it started. To import January and February separately, end the first range on January 31 and start the second on February 1.

Each preview can hold 20,000 sessions and finish dates combined. Use smaller title batches if finish dates alone exceed the limit. Keep the same range within a numbered batch sequence. Enve recognizes previously imported sessions when you repeat a range. Where available, it keeps the original recording duration and start and end offsets in seconds, even across tracks.

**Skip sessions** leaves listening history out of this import. Progress, bookmarks and finish dates still appear for review. With **Only books with activity** enabled, a book with no other activity appears only if a session falls inside the chosen range. Live date filtering still scans up to 50,000 sessions for the entire account. For larger histories use a backup or skip sessions to avoid the live history request.

### Import only books with activity

For a large Audiobookshelf backup or live server, choose **Only books with activity** in **Import reading data**. Enve includes books the selected reader finished, started, bookmarked or listened to in a recorded session. This also includes ebooks with saved progress. Reading status can still transfer when the percentage cannot be verified.

Enve filters before applying the 5,000-edition limit. The live filter can scan up to 50,000 titles per source library and 50,000 sessions per account, subject to request time and size limits. Imported collections and playlists contain only selected books. Leave the option off to bring over unread items in those lists. Shared metadata and media transfers are separate.

### Import from a live Audiobookshelf server

Set `ENVE_AUDIOBOOKSHELF_URL` to the Audiobookshelf base URL that the Enve service can reach, including any reverse-proxy path prefix. For example, use `https://audio.example.net/audiobookshelf`. In Docker, use the other container's network name or a reachable host address. The setting takes effect when Enve starts.

Choose **Audiobookshelf server** under **Import from**. Enter an Audiobookshelf API key, choose **Load libraries**, and select a source book library or all books that key can access. Review the destination editions before applying. The key's account supplies listening history and bookmarks, and its collections and playlists can map to new or existing private collections. Use **Import catalog metadata** for the separate shared-field review. Enve discards the key when conversion finishes and uses the configured server address for requests. [Audiobookshelf API key setup](https://audiobookshelf.org/docs/documentation/server-management/api-keys/)

[Desktop review](screenshots/AudiobookshelfLive.png) · [Phone-width setup](screenshots/AudiobookshelfLivePhone.png)

### Copy Audiobookshelf media

A standalone Enve administrator can copy original ebooks and audiobooks from a running server. Configure `ENVE_AUDIOBOOKSHELF_URL` as described [above](#import-from-a-live-audiobookshelf-server), then restart Enve. The source is needed only during migration.

1. In **Administration → Migration**, connect with an Audiobookshelf API key that allows downloads. Select a source library and an existing Enve library. A new private destination can be created under **Libraries**.
2. Choose **Preview**. It lists up to 25 source titles per page without downloading files. Ebook and audio editions have separate selections. Expand **Catalog details** to see what will accompany a new copy. Review the available space, current readers and pending invitations. Every reader who can open the chosen library can open its new titles.
3. Select the editions to copy. **Select ready on this page** leaves possible matches for manual review. The comparison checks titles, ISBNs and available Audible, Apple Books and Google Books IDs. Even matching IDs can refer to different recordings or files. Enve compares the ordered file hashes before committing. Identical content in this library is skipped, including read-only scanned sources. Different files are added separately.
4. Confirm the audience and start copying. The [server queue](#run-a-transfer-in-the-background) keeps copying when you close the tab. If interrupted, reconnect and preview again. Completed editions are marked **Already copied**. An incomplete edition starts over. Permission or source changes can require a new review.
5. In **Discover → Table**, use **Import catalog metadata** to update previously copied books or review optional covers. Each reader can use **Import reading data** with their own source key and Enve login. Exact listening positions and bookmarks require Enve download permission. A matching copy record helps identify the destination even after a title change.

New copies carry the subtitle, description, language, publication date or year, first series and sequence, genres and searchable tags when available. Both editions of a mixed title receive these shared fields. Narrators and Audible IDs follow the recording. Enve uses valid source values over embedded values and keeps embedded fields where the source provides none. If the series changes, the old series number is discarded. Reusing a previously copied file leaves local edits intact.

The key is used in memory during the transfer. Enve does not copy users, access grants or private history with the media. It reads the primary ebook and the ordered, included audio files, up to 500 files and 8 GiB per edition. The preview leaves a 256 MiB storage reserve. Personal history import checks up to 500 audio tracks per verification pass. New recordings can carry [Audiobookshelf chapters](#transfer-audiobook-chapters). Supported supplementary ebooks are available separately. Keep your originals. Undoing a reading-data import leaves the media in place.

#### Copy source covers

Select **Copy source covers** before starting an Audiobookshelf, Grimmory or Enve Library transfer. This option requires FFmpeg and starts off. Enve saves the current artwork locally for each new primary ebook and recording. Existing copies and supplementary ebooks keep their covers. Undo and restore include the copied cover. Changing or resetting it later protects that edition from transfer undo.

Enve accepts JPEG, PNG and WebP images up to 4 MiB and saves a JPEG up to 2 MiB. Missing or unreadable artwork leaves embedded covers in place. A denial of source access stops the affected copy.

Send `includeCovers: true` with a queue or individual copy request when the preview returns `canCopyCovers: true`. Each successful result then reports a `coverStatus` of `copied`, `missing`, `unavailable`, `supplementary` or `unchanged`.

#### Copy Audiobookshelf supplements

A workbook, map or other ebook marked as supplementary in Audiobookshelf can become a separate ebook in Enve. Look for **Supplement** beside the title. Select a file individually or choose **Supplements only** and **Select ready across pages**. The other bulk selections skip supplements. Review your selection before copying, since existing picks stay selected.

Enve uses the parent title and filename to name the new ebook. It leaves the parent ISBN, series, tags, description and reading history behind. The whole-library report counts supplements under ebooks and lets you filter them separately. Each page can show up to 20 supported supplements per title. Check **Titles with extra files** for remaining files. Save those separately before retiring your source.

[Desktop migration](screenshots/MediaMigration.png) · [Phone-width migration](screenshots/MediaMigrationPhone.png)

### Compare reader access before a transfer

Sign in as an administrator on both servers. In the preview, choose **Compare reader access** to see which usernames appear in both libraries and which readers could gain or lose access. Check **Destination only** first. These readers can open copied editions even though their usernames did not appear in the source library. Pending invitations are listed separately.

Matching usernames are suggestions. Choose **Link reader** beside a source reader with a stable ID, search for the destination username and check the library access shown under the account. Confirm the pair with **Save link**. Each account can appear in one pair for this administrator, source account and library pair. To correct a match, choose **Change link** or **Unlink**. A renamed source reader needs review. A removed reader or one who lost source access appears as unavailable.

Comparing readers makes no changes. A saved link records the match without creating a login, granting access or transferring private activity. Source IDs and usernames are visible to the comparing administrator. The link stores hashes of the source identity and name alongside local IDs. Confirm the audience again after saving links.

### Grant library access to linked readers

1. In **Compare reader access**, check **Grant access** for up to 25 linked readers on the current page. Only readers who lack access to this destination need a grant.
2. Choose **Review access**. Check the source and Enve usernames, book count and existing Enve privileges. Each reader will be able to open **every current and future book** in the destination. To share only selected books, use a separate library.
3. Confirm the grant. Preview the library again and check who can open the books before copying anything.

Enve checks source access again when you confirm. Guest and restricted Audiobookshelf readers and demo accounts cannot receive a whole-library grant here. If the Enve account allows downloads, the source must confirm download access. The reader keeps their existing Enve permissions. No reading activity or books move with a grant.

**Administration → Migration → Reader access grants** lists active grants from all administrators. Any administrator can remove selected grants after disconnecting the source. Leave each reader at least one library. Removal revokes API keys tied to that library. Notes, playback positions and media stay intact. Unlinking a reader leaves their access in place. To restore access, use **Accounts** or review the link again.

[Review access](screenshots/MigrationGrant.png) · [Review on a phone](screenshots/MigrationGrantPhone.png) · [Remove a grant](screenshots/MigrationGrantUndoPhone.png)

### Review possible duplicates before copying

Open **Administration → Migration** and preview a library. **Select ready on this page** leaves flagged editions unchecked. Expand **Compare with local editions** on a flagged title to see up to five matches, including previous copies and hidden editions. Check the format, file count, size, author, publisher, narrator and identifiers when available. The reasons show whether the title, ISBN, Audible ID, Apple Books ID, Google Books volume ID or a previous transfer triggered the warning. If one source record contains both audio and text, Enve leaves its shared Apple Books ID out of the copy because it cannot tell which edition owns it.

For a large move, run [Check whole library](#check-the-whole-library) and choose **Needs review**. Search by title or author across the whole report. Select **Ebooks only**, **Audiobooks only** or **Supplements only** to narrow the results. **Open edition** checks the source page again and opens the local comparison for that edition. If the edition has moved or its matches have changed, run a new check.

Use **Next result** to continue through the filtered list across pages, or **Back to results** to return to the current report page. Skipping and undoing a skip update the report counts and download without restarting the check. The rest of the report still reflects the original check. Run it again after other changes.

Choose **Skip for 30 days** to remove the edition from your current and saved selections. This affects only your administrator account. **Undo skip** makes it selectable again. Changed source files, displayed matches or library access require a fresh review.

Selecting a flagged edition authorizes Enve to download it and check the content. Identical files reuse the local record and keep its metadata. Different files create a separate edition. To reuse an identical hidden edition, restore it first.

[Compare an incoming EPUB with a local copy on a phone](screenshots/MigrationComparisonPhone.png)

### Undo or restore transferred copies

Go to **Administration → Migration → Transfer history** and choose **Review** beside a copy run. Select individual editions or all eligible copies, check the confirmation and choose **Undo**. This hides the copies from everyone and blocks new downloads and streams. It keeps the files in managed storage and leaves the source unchanged. Existing editions, copies with reader activity, edited records and books in collections or clubs are protected. The report keeps reader identities and activity private.

Choose **Restore hidden copies** to bring selected editions back. Enve verifies each file, including every audio track, before restoring access to the whole selection. Everyone with current library access can open them. If the library audience or selection changed, review it again.

You can restore without a source connection. Runs belong to the administrator who copied the files. If that account is removed, another administrator can restore its hidden copies. Transfers made before this history was recorded have no undo action. Keep a verified backup for a complete rollback, including accounts and reading data.

[Restore a hidden copy from transfer history](screenshots/TransferHistory.png)

### Roll back a household move

Open **Administration → Migration → Transfer history**. Select up to 25 copy runs from the same source account and library pair, with up to 500 editions in total. Choose **Review rollback**. A source connection is optional. You can review runs after restarting Enve or disconnecting the old server.

Review each change separately before confirming.

- **Copies** disappear for everyone. Enve keeps the files and allows you to restore them through the individual run review. Edited, reused and previously existing editions stay in place. Reading activity, notes and shared club picks protect copies too.
- **Reader access** applies to the whole destination library. Check each name and grant date. The list includes grants you made for this source account and library pair, even on another day. Removing a grant revokes the reader’s API keys for that library. Every reader must keep at least one library. Use **Reader access grants** to review older grants whose source could not be verified.
- **Private club lists** can be closed only if you imported them, still host them, never shared them and all their picks are eligible copies in this review. A list with changes or activity stays protected. Hiding a copy used in an eligible list requires selecting that list for closure too. Enve saves the imported picks for [90-day recovery](#recover-a-closed-reading-list).

Enve rechecks the selection when you confirm. If a check or write fails, none of the selected changes take effect. After a connection failure, reopen the review to check what happened. Restoring hidden copies leaves reader grants and clubs unchanged. Accounts, personal history, existing collections and source files stay intact. For a complete return to an earlier server state, restore a verified backup.

[Review rollback](screenshots/MigrationRollback.png) · [Review on a phone](screenshots/MigrationRollbackPhone.png) · [Confirm selected changes](screenshots/MigrationRollbackConsentPhone.png)

### Run a transfer in the background

In **Administration → Migration**, preview your Audiobookshelf, Grimmory or Enve Library source. Use **Select ready across pages** to include ebooks, audiobooks or both. Enve checks up to 20 pages from your current page, up to 500 selected editions. It keeps your manual picks, leaves possible matches for review and stops before a page that would exceed the limit. **Stop selecting** cancels the pass without changing your picks.

Check the selection and space needed. Choose **Save selection** first if you want to recover the remaining picks after a restart. Confirm the destination readers and choose **Copy**. You can close the tab. Reopen **Migration** with the same administrator account to follow progress or choose **Stop after this edition**.

Enve checks the source, destination access and file details again as it copies each edition. If the only new matches are books just added by this queue, Enve holds the edition for review and continues. Reconnect to compare those editions before copying them. Other changes to a reviewed match, the audience or the source, and failed copies, stop the queue. The server keeps credentials in memory and closes the source connection at the end. Signing out of the initiating session, losing access, reaching the 12-hour limit or restarting the server interrupts the queue. Reconnect and preview again to resume. Completed copies stay in **Transfer history** under one run, where you can review rollback.

### Resume a saved transfer

In **Administration → Migration**, preview your source library and select the editions you want. Choose **Save selection** to keep up to 500 editions across 20 preview pages. Each administrator can keep one selection per source account and library pair, up to 50 batches. Selections expire after 30 days of inactivity. Enve saves page numbers and edition fingerprints. Source keys, passwords, book titles and reader details stay out of the saved batch.

Reconnect to the same source account, choose the same libraries and preview again. **Resume saved** checks the saved pages and looks for missing editions on the open page and neighboring pages. If a title moved farther, choose **Search more pages**. Each pass checks up to 20 pages you haven’t searched yet. Enve matches the original edition fingerprint and keeps verified picks from earlier passes. **Stop search** cancels the current pass. Searching never copies books or changes the saved batch.

Changing your picks or switching preview pages ends the extended search. Choose **Resume saved** to start again. Changed editions need a fresh selection. Review the audience, available space and skipped editions. Save again to update the page numbers. Confirm sharing again before copying. Each successful copy leaves the batch automatically. **Discard saved** clears the selection and keeps previously copied books.

### Move from Grimmory or another Enve Library

Keep `GRIMMORY_URL` unset on the standalone destination. Add one or both source addresses to the service environment and restart Enve Library. Use HTTPS when sending credentials over a network.

| Setting | Source |
| --- | --- |
| `ENVE_LIBRARY_IMPORT_URL` | An Enve Library server, including the older integrated mode |
| `ENVE_GRIMMORY_IMPORT_URL` | A Grimmory server with a local account that can download books |

1. Open **Administration → Migration** and check the source address. Sign in to the source with a local account that can download the files. Enve keeps the source tokens in memory. A [running transfer](#run-a-transfer-in-the-background) keeps its connection when you leave the tab. An idle connection expires after 15 minutes.
2. Choose the source and destination libraries. Preview the editions, space required and readers who will gain access. One title can have both a book and an audiobook. Check each edition you want, confirm access and start copying.
3. [Save your selection](#resume-a-saved-transfer) to resume after an interruption. Completed editions stay available. Check flagged matches before copying a different version. The source originals stay in place. Keep the source configured until readers have finished importing.
4. With an Enve source, each reader can [sign in and import directly](#bring-your-reading-history-from-another-enve-library) or export catalog JSON with **My reading data**, **Highlights and bookmarks** and **Verify files for exact locations**. From **Discover → Table**, import reading data into their own destination account. A mixed source title splits into editions, each with its own positions. The primary edition keeps the rating, status and finish dates. Check the import report before retiring the old server.

The media step copies files, basic metadata, supported audiobook chapters and [optional source covers](#copy-source-covers). Grimmory sources can supply DRM-free MOBI, AZW, AZW3 and FB2 editions. Enve keeps the source file alongside a converted EPUB. The preview checks the 64 MiB conversion limit on both Grimmory and Audiobookshelf sources. Encrypted books can still fail during conversion. Accounts, source permissions, book clubs and cover edit history stay on the source. Administrators can [review and grant local access](#grant-library-access-to-linked-readers) separately. Each reader can [bring their own Grimmory history](#bring-your-reading-history-from-grimmory) separately. Reading-data undo leaves copied media in place. Keep a backup for full rollback.

[Enve source review](screenshots/LibraryMigration.png) · [Grimmory review on a phone](screenshots/LibraryMigrationPhone.png)

### Bring your reading history from Grimmory

After the media transfer, sign in to your own Enve account and open **Discover → Table → Import reading data**. Choose the destination library and **Grimmory server**. Check the address configured by the administrator with `ENVE_GRIMMORY_IMPORT_URL`. Sign in with your own Grimmory account with download permission. Choose a source library and select **Preview**.

- Review matches before importing. Choose which private shelves to bring across. Public shelves and the Kobo shelf stay on the source.
- A rating of 9 out of 10 becomes 4½ stars. Enve keeps existing ratings and statuses. The primary edition receives the latest finish date, rating and supported status. Partially read, won’t read and unset have no exact equivalents and are skipped.
- Choose **Reading and listening sessions** to check each title for activity. Enve matches sessions by file type. The preview reports unsupported statuses and sessions it could not match, including cases with several files of the same type. Existing local progress stays in place.
- Choose **Bookmarks, highlights and notes** for PDF and audiobook bookmarks, quoted EPUB highlights and their notes. Review unplaced quotes in [Notebook](#find-a-passage-in-notebook). Enve skips EPUB bookmarks that only have a CFI, ambiguous editions and source marks without a usable title or passage.
- The same option brings over EmbedPDF v1 highlights, underlines, wavy lines, strikethroughs, ink and text notes. Enve places drawings only on a verified copy of the PDF. Open **Saved marks** to jump to a page, edit a note or move a mark to Notebook trash. Text boxes become notes. Stamps, unsupported shapes and legacy PDF.js drawings stay on the source.
- Choose **Reading and listening positions** for PDF and comic pages and audiobook offsets. When Grimmory provides a chapter path and percentage within that chapter independently of CFI, Enve can resume an EPUB at chapter-level precision. The path must match a single chapter in the destination. Enve skips CFI positions and ambiguous timestamps.
- Enve reads source files to compare SHA-256 hashes for resume and anchored bookmarks. Verification requires download permission and covers up to 500 files or tracks, 2 GiB per file and 8 GiB in total. The preview accepts up to 10,000 marks. If a transfer exceeds these limits, you can still import the basic history with those options cleared.
- The preview accepts up to 5,000 editions, 20,000 sessions and finish dates combined, and 16 MiB of normalized data. Sign in again for another preview. Use **Previous imports → Undo** to reverse imported changes and keep later edits.

### Bring your reading history from another Enve Library

After the books arrive, sign in to your own destination account. Open **Discover → Table → Import reading data**, select a destination library and choose **Enve Library server**. Check the displayed source address before entering your source credentials. Choose **Sign in to source**, select the library and click **Preview**. Review the matches, map any private collections you want to keep and choose **Import**. **Previous imports → Undo** reverses the recorded changes while preserving later edits.

The destination must have `ENVE_LIBRARY_IMPORT_URL` configured. Only use servers you trust. A local source login with download permission lets Enve verify exact positions. The source must support Enve catalog export with file verification. Enve keeps the connection in memory for up to 15 minutes of inactivity and releases it after the preview. Sign in again to start a new preview. For more than 5,000 editions or 16 MiB of export data, use smaller filtered JSON exports. Remove the import setting once everyone has finished.

### Transfer audiobook chapters

The migration preview lists chapter counts for edited Enve recordings and chapter lists supplied by Audiobookshelf or Grimmory. New recordings accept up to 2,000 named chapters, starting at zero and increasing within the recording. Enve checks the list against the actual audio duration during import. If it cannot use the list, the transfer report says so and the recording keeps its file chapters. Existing editions keep their local edits. Choose **Restore original** in the chapter editor to return to the original markers or track boundaries without moving your listening position.

### Manage covers

Open a book and choose **Manage cover**. Select a JPEG, PNG or WebP up to 4 MiB, compare the images and choose **Save cover**. Audiobook art uses a centered square crop. Enve saves a JPEG up to 1,600 pixels per side in its own database. This requires permission to edit metadata and FFmpeg on the server.

For scanned media Enve looks beside each book for artwork with the same filename stem, such as `Dune.jpg` beside `Dune.epub`. In a dedicated subfolder it also accepts `cover` or `folder` artwork in a supported image format. Put artwork for a multi-disc set in its parent folder. To avoid assigning one image to unrelated books, use matching filenames in the library root and in folders with multiple titles.

A custom image takes priority over folder art, then embedded art. **Restore folder cover** or **Restore embedded cover** returns to the original. If there was no original, choose **Remove custom cover**. Scans leave custom images in place. To prevent reviewed imports from replacing a cover, protect its field in **Edit catalog metadata**. This still allows deliberate changes in **Manage cover**.

[Desktop cover editor](screenshots/NativeCover.png) · [Audiobook cover on a phone](screenshots/NativeCoverPhone.png)

### Find a cover on Open Library

Administrators can enable **Open Library** under **Administration → Metadata → Providers**. This also enables the provider for eligible single-book metadata lookups. Under **Provider order**, select a library and uncheck **Let editors search for covers when Open Library is enabled** to disable artwork search there. Save the library settings.

1. Open a book and choose **Manage cover → Find a cover on Open Library**. Check the title and optional author or enter an ISBN in the title box. Opening the editor sends no search request.
2. Choose **Search**. Enve sends the entered title and author, or just the ISBN, to [Open Library](https://openlibrary.org/dev/docs/api/search). ISBN searches prefer the matching edition’s cover when available. Enve loads [cover images](https://openlibrary.org/dev/docs/api/covers) through the server, including from Internet Archive mirrors.
3. Choose a result. **More covers for this book** shows alternate artwork for that work. **Compare** returns to the current and proposed images. Check the crop on audiobook covers.
4. Choose **Save cover** to replace the image. Closing the editor discards the proposal. To go back after saving, restore the source cover. This does not recover an earlier custom upload.

This is an editor-initiated search for one book at a time. Background scans and scheduled metadata jobs never fetch these images. Results expire after 15 minutes or sooner if the server restarts, the cover changes or its library changes. Search again for a fresh list.

### Move cover art between catalogs

For another Enve Library, open **Discover → Table → Export**, select **JSON** and **Cover art**, then preview and download the catalog. Include up to 50 books per export. For Audiobookshelf, select **Include cover art** in **Import catalog metadata** with either the live server or a backup as the source. Use **Cover title filter** to narrow the source titles to up to 50 books. Enve reports how many selected books in a backup lack usable art. Audiobookshelf includes images saved in its metadata directory in backups. Covers stored next to the media are available through the live import. [Audiobookshelf backup contents](https://github.com/audiobookshelf/audiobookshelf-docs/blob/master/docs/documentation/server-management/backups.md)

In **Import catalog metadata**, choose **Book cover** or **Audiobook cover** under **Fields to copy**. The preview shows the current and incoming images. **Fill empty fields** keeps existing images. Choose **Replace with export values** and confirm to replace an unlocked cover. Audiobook images are cropped square. The audiobook player prefers the audiobook cover, and catalog cards can fall back to it when book art is absent.

Cover migration requires both single-book and bulk metadata editing permissions. Standalone imports store the selected cover and metadata together without changing the original files. In integration mode, Grimmory settings control cover writeback. Enve reads back the saved image after applying the change. [Grimmory cover settings](https://grimmory.org/docs/tools/cover-art-settings/) · [Grimmory metadata persistence](https://grimmory.org/docs/metadata/metadata-settings/)

[Desktop cover comparison](screenshots/CoverMigration.png) · [Phone-width book cover review](screenshots/CoverMigrationPhone.png) · [Audiobookshelf backup cover review](screenshots/BackupCoverMigration.png) · [Phone-width backup setup](screenshots/BackupCoverMigrationPhone.png)

### Review BookDrop imports

Use BookDrop to review files before copying them to managed storage. Keep each inbox separate from Enve data, scanned folders and approved media roots. Choose one of the following configurations.

#### Separate inboxes for different libraries

Use **Administration → Libraries** to find each library ID. Mount incoming files read-only and assign one inbox to each participating library. This example assumes libraries 1 and 2 already exist.

```yaml
services:
  library:
    environment:
      ENVE_BOOKDROP_FOLDERS: '[{"libraryId":1,"path":"/incoming/books"},{"libraryId":2,"path":"/incoming/audio"}]'
    volumes:
      - /srv/incoming/books:/incoming/books:ro
      - /srv/incoming/audio:/incoming/audio:ro
```

Leave `ENVE_BOOKDROP_FOLDER` empty. Under **Libraries → BookDrop**, choose **Library inbox**. This selects both the queue and its destination. Helpers need BookDrop access, upload permission and an assignment to that library. Each inbox has its own pending files, scan report, import history and schedule. Changing inboxes clears checked files after confirmation. Changing the folder or the library ID starts a separate import history for that mapping.

[Library inbox on desktop](screenshots/LibraryInbox.png) · [Audiobook inbox on a narrow screen](screenshots/LibraryInboxPhone.png)

#### One shared inbox

Set `ENVE_BOOKDROP_FOLDER` to an absolute path outside Enve's data and scanned library folders. In Compose, add the environment variable and the read-only mount to the existing `library` service. Keep your other settings and mounts.

```yaml
services:
  library:
    environment:
      ENVE_BOOKDROP_FOLDER: /inbox
    volumes:
      - library-data:/app/data
      - /srv/books/incoming:/inbox:ro
```

With this setting the inbox is shared. Administrators and accounts with BookDrop access, upload permission and at least one assigned library see every pending filename and its metadata. They can only import into their own assigned libraries.

#### Review and import

Enve scans each inbox on startup. Open **Libraries → BookDrop** and choose **Rescan folder** after adding files. Choose a destination or library inbox and select up to 30 items on the current page. Choose **Review selected**. Each file or grouped audiobook can total up to 8 GiB. A grouped audiobook counts as one item even when it contains more than 30 tracks.

#### Import an audiobook with multiple tracks

Put the tracks for each audiobook in their own folder under the standalone BookDrop inbox. Enve groups consecutive track numbers automatically. For multiple discs, give each disc its own numbered subfolder.

```text
incoming/
  Sea Glass/
    Disc 1/
      01 - Salt.mp3
      02 - Deep Water.flac
    Disc 2/
      01 - Homecoming.mp3
  The Night Ferry/
    01 - The Crossing.mp3
    02 - Moonrise.mp3
```

For a grouped set, select the audiobook and choose **Review selected**, then **Show tracks**. If Enve cannot infer the order, each file stays available separately. To combine them, clear any selection and choose **Review as one audiobook** beside the folder. The review includes every recording in that group, even those on other queue pages. Importing one recording separately removes the option to combine that set.

Select a track and use **Move up**, **Move down**, **To first** or **To last**. On a keyboard, use Alt with the up or down arrow. For more than five tracks, enter a **Position** and choose **Go to** to find a track or **Move here** to move the selected track. **Reset order** restores the original list. When using **Review as one audiobook**, confirm the order after the last move.

[Review track order on desktop](screenshots/BookDropTrackOrder.png) · [Review on a phone](screenshots/BookDropTrackOrderPhone.png)

The title, author and other edits apply to the entire recording. Enve copies up to 500 tracks into managed storage in their original formats. You can remove the inbox mount after import. Playback, chapter navigation, library moves and [M4B export](#audiobook-exports) use the managed copies. To leave large recordings in place, [connect a read-only folder](#scan-an-existing-collection).

Files directly in the inbox stay separate. M4Bs in a book folder also stay separate unless you include a [track playlist](#order-an-audiobook-with-a-playlist). Keep unrelated recordings out of the same numbered folder. When Enve detects a numbering gap, a missing disc or a track total larger than the files present, check the scan report. Finish copying the set, then rescan and review it again. Without a playlist, track total or previous scan, a missing final track may be undetectable.

[BookDrop queue](screenshots/BookDropAudioQueue.png) · [Disc and track order](screenshots/BookDropAudio.png) · [Phone layout](screenshots/BookDropAudioPhone.png)

#### Edit the selected metadata

[![Reviewing a shared BookDrop inbox](screenshots/NativeBookDrop.png)](screenshots/NativeBookDrop.png)

[Phone inbox](screenshots/NativeBookDropPhone.png)

If the filenames follow a pattern, select **Title - Author**, **Author - Title** or **Series - Number - Title**, then choose **Reread names**. Use a space on both sides of each hyphen. Files that do not match retain their current metadata. Review each title and correct authors, series, publisher, language or tags. Check several files within the review to apply the same field to all of them. The import includes every item in the review.

Choose **Import**. Enve copies accepted files into managed storage and leaves the originals in place. Identical files in the destination count as duplicates and keep their existing metadata. Different files with an occupied name stay pending. Rename the incoming file, rescan and review it again. Enve remembers unchanged imports across restarts. If a whole scan fails, the previous queue stays visible and imports wait for a successful rescan.

[BookDrop on desktop](screenshots/BookDropReview.png) · [BookDrop on a phone](screenshots/BookDropReviewPhone.png)

### Schedule scans

Under **Libraries → Scheduled scans**, choose a configured task. Use **Scan now** for a single run or enter a schedule, check **Run on a schedule** and choose **Save schedule**. The six fields are second, minute, hour, day of month, month and day of week. For example, `0 30 3 * * MON` runs at 03:30 each Monday in the server time zone shown above the field. The next run appears in your browser's local time.

Library scans cover all configured library folders. A task manager needs library management access and an assignment to every scanned library. Inbox scans require BookDrop access and only refresh the queue. Separate inboxes have a task for each assigned library. Inbox scans run one at a time. Enve checks the schedule owner's permissions again at each run and disables the schedule if access has been revoked. Folder watches and `ENVE_SCAN_MINUTES` run independently.

[Scheduled scans](screenshots/NativeSchedules.png) · [Phone layout](screenshots/NativeSchedulesPhone.png)

### Custom fields

Open an edition and choose **Custom fields → Add fields**. Catalog editors can record up to 20 short text fields per edition. For example, enter **Location** as the field name and **North reading room** as its value. Anyone with access to that edition can see those fields. Enve stores them in its own database and leaves the file unchanged.

In **Discover → Tags & filters → Custom**, type **Location** and choose **Contains** with **North**. Use **Is exactly** for a complete value or leave **Contains** empty to find every edition with that field. Names and values ignore case. You can combine one custom field with tags, ranges and other filters, then choose **Save smart shelf** to keep the search. Tag suggestions show counts before the custom field is applied.

[Editor on desktop](screenshots/CustomFields.png) · [Editor on a phone](screenshots/CustomFieldsPhone.png) · [Search on desktop](screenshots/CustomFilter.png) · [Search on a phone](screenshots/CustomFilterPhone.png)

### Compare editions

To keep a translation, a recording and a print edition together, open one of them and choose **Add editions**. Review the suggestions or search by title or author. Selecting an edition that already belongs to a group brings that entire group with it. Enve shows the other titles before you confirm.

![Comparing two ebooks with a full-cast audiobook](screenshots/Editions.png)

[Compare editions on a phone](screenshots/EditionsPhone.png)

- **Compare & manage** shows each edition’s cover, formats, publication details and your own progress. Choose a title to open that edition. **Edit details** lets you name an edition and record when the work first appeared.
- **Make main** chooses the default edition for readers who haven’t started the book. Discover shows your most recently used matching edition. Filter by audiobook to see the recording even if you read the ebook last.
- **Remove** separates the edition. Its files, bookmarks, notes and progress stay with it. Removing the second-to-last member ends the group. Enve stores the links and custom labels in its own database.
- Catalog editors with access to every member can group up to ten records across libraries. Other readers see only the editions they can access. Changes apply to the shared catalog. Reading, narration and listening positions remain separate.
- If a book has been deleted from Grimmory, an administrator can open a surviving edition and choose **Review missing editions** → **Unlink missing**. Enve checks each missing ID again before it removes any links. If the main edition is missing, the surviving edition with the lowest ID becomes the main one. Files, labels and history stay intact.
- The statistics summary counts a finished work once. The yearly goal retains credit for each distinct edition finished. Downloads, OPDS and device sync still address individual editions.

### Find and review duplicate records

From **Discover**, choose **Find duplicates**. Scan a library or search across your accessible libraries. **Strict** uses valid ISBNs and edition identifiers, including Apple Books and Google Books IDs. Conflicting store IDs distinguish editions when another identifier matches. **Balanced** also uses shared work identifiers and matches on title and author. **Wide** adds matching filenames. Results distinguish potential duplicates, ebook and audiobook pairs, and other editions.

Open a pair to review its metadata and matching evidence. **Compare files** checks the bytes of the two primary files when both have the same single-file format and each is at most 128 MiB. A metadata match alone can include different files. Dismiss a result to hide it for your own account. Find it under **Dismissed** to restore it. If the relevant metadata or file identity changes, Enve offers the pair again.

In standalone Enve Library, editors can choose the main record and select **Preview metadata** for two likely duplicates in one library. Check the fields you want to copy. Enve can fill empty authors, subtitle and description fields and add missing genres, tags and moods. Locked fields stay put. Changing the main record clears your choices. If either book changes, review a fresh preview before copying.

Open **Find duplicates → Show history** to undo your own merges. Enve restores only fields that are still unlocked and unchanged. If a field was locked after the merge, you can unlock it and return to history to restore it. Both books keep their own files, links, ratings and reading positions.

[Preview a metadata merge](screenshots/DuplicateMetadata.png) · [Undo unchanged fields on a phone](screenshots/DuplicateMetadataUndoPhone.png)

### Combine duplicate copies

In standalone Enve Library, an administrator can choose a main record in **Find duplicates**, select **Preview combined listing**, check the filenames and confirm **Combine copies**. Discover shows one listing with the main record’s metadata. Open **Copies** on the book page to switch files. If the main record goes offline, available copies return to the catalog.

A listing can hold up to ten copies in the same library and format. Enve checks title, authors, language, series and edition details. Use **Group as editions** for translations, different formats and alternate recordings. Separate an existing edition group before combining copies.

- For EPUBs, Enve compares the names and contents of the unpacked files. Each expanded book must fit within 128 MiB.
- For audiobooks, Enve checks narrators, duration, track and chapter timing, then compares the audio stream of each track. A different tag or embedded picture can leave the recording unchanged.
- PDFs and comics need the same language and a matching ISBN or edition identifier. Enve checks the files during preview and again when you confirm. Each comparison has a 90-second limit. The CBR and CB7 reader also limits each pass to 15 seconds of CPU time and 20 seconds of elapsed time. If the checks fail, both listings stay separate.
- For PDFs, Enve compares page dimensions, extracted text and every rendered page in order. Rendering uses 1,280 pixels on the long edge. Very fine details, embedded files and interactive features may differ. The limits are 1 GiB, 2,000 pages and 32 MiB of extracted text per file. Encrypted PDFs stay separate.
- For CBZ, CBR and CB7, Enve compares the original image bytes in reader order. Repacking the same pages is fine. Reordering or recompressing the images can prevent a match. Each archive and its expanded images must fit within 2 GiB, with at most 32 MiB per image.

[Check comic images](screenshots/VerifyComic.png) · [Check PDF pages on a phone](screenshots/VerifyPDFPhone.png)

Both originals remain on disk. Existing links, shelves, club picks, notes, ratings and reading or listening positions stay with their original IDs. A collection containing both copies still shows both. To separate them, choose **Find duplicates → Combined copies → Show copies → Undo → Separate listings**. Later edits stay with the copy you edited. Separate the copies before moving one to another library.

[Preview the listing](screenshots/CombineCopies.png) · [Switch copies on a phone](screenshots/CombineCopiesPhone.png) · [Separate the listings](screenshots/SeparateCopiesPhone.png)

### Group editions and share storage

Choose the main record and **Group as editions** to see the pair together in Discover. The review shows any existing edition groups that will be included. Each member keeps its file, progress, notes, and ID. Scans cover up to 5,000 books and expire after 30 minutes. Narrow the query if a scan reaches its limit.

After an identical file comparison, select the source copy and choose **Preview shared storage**. The bundled Grimmory backend can use copy-on-write to share data blocks between two single-file books on the same supporting local volume. Each book keeps its own record, path, file ID, notes and progress. Later edits to either file are independent. Administrators and library managers with download access can apply the preview for books they can access. Available disk space may still depend on snapshots and existing shared blocks. If the filesystem or file attributes prevent a safe exchange, Enve keeps the original files in place. If Enve cannot verify a completed exchange, it preserves the prior file and reports the staging location in the server log. [macOS clonefile](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/clonefile.2) · [Linux reflinks](https://www.man7.org/linux/man-pages/man2/ioctl_ficlone.2.html)

[Compare copies on desktop](screenshots/DuplicateReview.png) · [Review matches on a phone](screenshots/DuplicateReviewPhone.png) · [Preview shared storage](screenshots/DuplicateStorage.png) · [Shared storage on a phone](screenshots/DuplicateStoragePhone.png)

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

### Find a passage in Notebook

Open **Notebook → Highlights** to search across your books by passage, note, title, author or chapter. Filter by source to see highlights from Kobo or KOReader, or choose **With notes**. **Open in reader** takes you to the passage without moving your saved reading position just by opening it.

![Notebook with highlights from Enve and Kobo](screenshots/NotebookHighlights.png)

[Notebook on a phone in the parchment theme](screenshots/NotebookHighlightsPhone.png)

If a note has no reliable location, choose **Needs review → Find passage**. Compare the chapter and surrounding words, select the passage, then choose **Attach highlight**. **Open in reader** takes you straight to the selection. Attaching alone leaves your reading position unchanged.

Enve searches the original reflowable EPUB or KEPUB. It ignores differences in spacing and checks the surrounding words to distinguish repeated lines. If it can't identify the passage, your quote and private note stay in Notebook. Changes to the note or edition during review require a fresh search.

[![Comparing two matches for the same quote in Notebook](screenshots/HighlightPlacement.png)](screenshots/HighlightPlacement.png)

[Find passage on a phone](screenshots/HighlightPlacementPhone.png)

**Sync details** shows where an EPUB or KEPUB highlight has reached each reader. **Ready to send** means Enve can place the passage. **Awaiting confirmation** means the server offered it. **Received** means the reader confirmed that revision. A KOReader with both binary and filename links has a separate row for each connection.

Choose **Refresh** to check the passage and receipts again. **Retry sync** or **Send again** queues the highlight for the selected connection. Run sync on that reader, then refresh the dialog. Kobo collects the book’s highlights together. KOReader collects individual changes through the plugin. A retry keeps the note, highlight ID and reading position intact.

[![Sync details for a confirmed Kobo highlight and a KOReader awaiting confirmation](screenshots/HighlightSync.png)](screenshots/HighlightSync.png)

[Sync details on a phone](screenshots/HighlightSyncPhone.png)

**Export** downloads every matching highlight across all pages. Choose Markdown for a reading journal, CSV for a spreadsheet or JSON to keep the original locators. Exports include private notes. Only books and editions you can still access appear in results or exports.

Select highlights to move them to **Trash** or restore them together. Restoring a Kobo highlight keeps its original device ID. If you've highlighted the same passage again, resolve the duplicate before restoring the old one. Permanent deletion is available in Trash.

PDFs and CBZ, CBR and CB7 comics open in the same browser reader. Your page and bookmarks sync to your account separately for each edition. EPUBs with embedded SMIL narration offer **Read aloud**. You can repeat a passage or move to the next or previous one. Narration and ordinary reading have independent saved positions.

### Listen to an EPUB

For a reflowable EPUB without playable recorded narration, open **Speak** in the reader. Choose **Play** to start at the visible page or select a line and choose **From here**. Enve highlights the current passage as it reads. Use the arrows to move by sentence, the circular arrow to repeat, or **Bookmark** to save the passage. Pausing and resuming starts the sentence again.

![An EPUB with the spoken sentence highlighted in Readium](screenshots/Speech.png)

[Speech controls on a narrow screen](screenshots/SpeechPhone.png)

Choose a voice and a speed from 0.5× to 2×. **Device** voices run locally in your browser. **Enve** voices run on your own server using eSpeak NG, included in Docker. Enve sends no passage to an external speech provider. If a saved voice is unavailable on another computer, choose one from its list.

**Resume saved** returns to the last spoken sentence for that account and edition. Finishing the book clears the speech position. Turning a page manually stops speech. Ordinary reading, recorded narration and audiobook listening keep their own positions.

Speech needs well-formed chapter markup with selectable text. Image-only pages, fixed layouts, chapters over 2 MiB and chapters with over 30,000 passages are unsupported. Long sentences are split into shorter passages.

### Browse comics and magazines

In standalone mode, open **Discover → Comics & magazines**. Search by publication or series label and choose **Comics** or **Magazines**. Each library, volume and series label keeps its own run. Open a cover to see issues, then choose an edition or use **Continue reading** to return to a saved page.

- **Comics** show numbered issues in reading order, followed by specials. A double issue such as #2–3 covers both numbers. Annuals and duplicate editions stay visible without filling gaps in the regular run. New archive imports read ranges and special formats from ComicInfo.xml. Older imports can use filenames.
- **Magazines** show the latest issue first, grouped by year. Try `Tidelines - March-April 2024.pdf`, `Tidelines - 2024-05.pdf` or `Tidelines Vol 2 Issue 7.pdf`. A PDF can also join the rack through a series name and publication date or issue number. Use **Edit catalog metadata** to correct a series name or number. Poppler renders page one when an issue PDF has no supplied cover.
- **Gaps** appear only between numbered issues. For unnumbered magazines, the rack lists months between dated issues without claiming a monthly schedule. The display shows up to 24 ranges. No files are renamed or moved.

Clients can discover `issue-rack-v1` and call `GET /api/v1/books/issues?kind=magazines&q=Tidelines&page=0`. Use `kind=all` or `kind=comics` for other views. Pass a publication’s numeric `key` and a zero-based `page` to the same endpoint for its issues. Pages hold 12 publications or 24 issues. A single run supports up to 10,000 editions. Catalog keys respect library restrictions and omit private progress.

### Read comics

Upload a CBZ, CBR or CB7 file, scan a folder of issues or review new arrivals in BookDrop. Enve puts page 2 before page 10 and reads the series, issue number, credits, tags and front cover from `ComicInfo.xml` when available. Comics marked `YesAndRightToLeft` open in manga order.

In standalone mode, writers appear as authors. Enve also keeps separate lists of pencillers, inkers, colorists, letterers, cover artists, editors and translators. Search a name in **Discover**, or open **Tags & filters** and choose a role under **Comic credits**. You can save those filters as a smart shelf.

New imports read these credits from the archive. For an issue already in your library, open **Edit catalog metadata → Comic credits → Fill empty credits from file**. Enve leaves populated and protected roles alone. Review the names in billing order, one per line, then select **Save metadata**. Enve keeps the original comic unchanged. Full catalog exports and metadata sidecars carry the credits. Choose the roles to restore during a reviewed metadata import.

[Comic details](screenshots/ComicCredits.png) · [Phone layout](screenshots/ComicCreditsPhone.png) · [Edit credits](screenshots/ComicCreditsEditorPhone.png)

![Enve Library reading a right-to-left comic](screenshots/ComicReader.png)

Swipe, use the arrow keys or type a page number and press Enter. **Fit width** enlarges the art for scrolling. Choose **Two pages** (**Pair** on narrow screens) to keep the first page alone and read the rest in spreads. Switch reading direction in the toolbar to reverse the page order in each spread. If a page fails to load, retry it without losing your last good position.

The first and last pages link to the previous and next available issues in the same library, series and volume. Enve flags gaps and lets you choose between editions.

[CBR in the browser](screenshots/ReplacementReader1260.png) · [CBR on a phone](screenshots/ReplacementReader390.png) · [Two-page manga view](screenshots/ComicSpread.png) · [Phone layout](screenshots/ComicReaderPhone.png) · [Continue to the next issue](screenshots/ComicNextPhone.png)

Use unencrypted CBZ (stored or deflated ZIP), CBR (RAR) or CB7 (7z) files containing JPEG, PNG, WebP or GIF pages. CBR and CB7 downloads always keep the original archive. CBZ downloads include any [metadata an administrator writes to the file](#write-catalog-metadata-to-an-epub-or-cbz). Enve reads up to 20,000 pages, 32 MiB per page and 4 MiB of directory data. It ignores hidden files and falls back to the filename if the optional metadata is malformed or exceeds 512 KiB.

The Docker image includes the CBR and CB7 reader. It reads individual pages without extracting archives to disk. Use single-volume archives with UTF-8 filenames and up to 8 GiB of expanded content. For large books, CBZ gives faster page turns. Solid archives can require decoding earlier pages to reach a later one, and particularly slow reads may time out.

## First installation

To start a standalone server on this computer, run the following from the project directory with Docker Compose installed.

```sh
docker compose up --build -d --wait
docker compose exec library cat /app/data/.enve-setup-code
```

Open [Enve Library on this computer](http://localhost:8090). Enter the private setup code, choose the administrator username and set a password of at least 15 characters. The code changes on restart until setup succeeds. Enve then disables setup and removes the code file. Existing installations skip this step.

On an empty **Hearth**, choose **Upload books, comics or audio**. To index an existing collection, first [mount a media root](#scan-an-existing-collection), then choose **Connect a server folder**. The default Compose port is available only on the host. For other devices, configure a reachable address through a reverse proxy and set `PUBLIC_ORIGIN` to the exact browser origin. Open **Connect Enve Book Player** for the server address.

### Invite a reader

Under **Administration → Accounts → Invite a reader**, name the invitation and select the libraries to share. Copy the code before closing the panel. Give the reader the server address and code privately. They can open **Use an invitation** on the sign-in page and choose their own username, email and password.

Each invitation grants reading, listening and download access to the selected libraries. It expires after 72 hours or the first successful registration. Revoke unused codes in **Accounts**. Edit a registered account there to change its permissions. Book club membership still requires a separate club invitation within the same Enve account.

### Read together in a book club

Open **Clubs** in the same library session. Create a club or enter a club invitation and choose **Join**. A club invitation works once for 24 hours. A host can replace or revoke it under **Members and invitations**. Each reader needs access to the selected book through their own library account.

[Host meeting controls](screenshots/ClubMeeting.png) · [Reader on a phone](screenshots/ClubMeetingPhone.png) · [Past discussion](screenshots/ClubArchive.png) · [Phone archive](screenshots/ClubArchivePhone.png)

1. Open **Nominations and voting**. Search the catalog, nominate a title and vote. The host can set an optional finish date before choosing **Start reading**.
2. The host can schedule a meeting with a checkpoint. Times appear in each reader’s local time zone. Choose **I’m going** to RSVP or select it again to withdraw. Meetings and finish dates appear in the **Clubs** agenda. Use **Refresh** in the room to see other readers’ changes.
3. Choose **Show discussions through** to reveal posts up to your place in the book. New posts use your selected checkpoint. You can remove your own posts and hosts can moderate posts they can see. This setting is separate from your reading and listening positions.
4. The host can choose **Finish read**. The discussion moves to **Past reads**, where readers can browse older posts up to their own last checkpoint. The archive is read-only.
5. To hand over the club, open **Members and invitations → Members** and choose **Make host**. This cancels the outstanding invitation. Readers can leave from **Club membership**. Leaving clears votes, RSVPs and manual spoiler checkpoints, including those on past reads. Published posts and personal reading and listening positions stay in place.

### Recover a closed reading list

If you closed an unused private list during a household rollback, sign in as the administrator who imported it. Open **Clubs → Reading lists → Review closed lists**. You have 90 days from closure to recover the list without the original JSON file or a connection to the source server.

1. Check the number of unavailable picks. Restore hidden editions in [Transfer history](#undo-or-restore-transferred-copies), then choose **Refresh**. Every pick needs the original catalog entry and matching file hash.
2. Choose **Restore** and confirm **Restore club**. Enve creates a new private club with just you as host. It preserves the pick order, current read, finish date, archive dates and upcoming meeting. Send fresh invitations when ready. Book visibility and reader access stay unchanged.
3. To remove a saved list you no longer need, choose **Discard** and confirm **Discard permanently**. Restoring or reimporting the same list also removes its recovery entry.

Only closures through migration rollback on versions with this feature qualify. Server backups can retain older copies of the data.

### Move a club reading list

1. On the original server, open **Clubs → Reading lists** as the host. Choose a club and **Export**. The JSON file contains the club name, visible nominations, current read, finish date, upcoming meeting and up to 200 recent past reads. The export reports how many entries it skipped. Keep the file private.
2. On the new standalone server, sign in as the new host and open **Clubs → Reading lists → Import reading list**. Choose the file and the library containing your books. The file limit is 2 MiB.
3. Choose **Preview**. Review editions, skip unwanted titles and check the dates. Books without a match stay out. You can include the same book in the archive more than once.
4. Choose **Create club** with the selected books. This creates a private club with you as its only member. Invite each reader with a fresh invitation. Votes, posts, personal checkpoints, memberships and attendance stay on the original server.

[Desktop reading list preview](screenshots/ClubListTransfer.png) · [Phone reading list preview](screenshots/ClubListTransferPhone.png)

Applying the same file twice under the same account is blocked, including after a restart. Review your selection before creating the club. Importing a list does not merge into an existing club.

### Remove a reader

In **Administration → Accounts**, choose the reader and expand **Remove account**. A standalone installation checks club memberships before enabling removal.

- Choose an existing member to take over each shared club. If a member is outside the first 25 choices, select **Another member** and enter their exact username. A transfer cancels the outstanding club invitation.
- For a one-person club, explicitly confirm permanent removal of that club and its discussions. To preserve the club, have another reader join first and refresh the review.
- Type the account username and choose **Remove account**. If membership changed, review the choices again. If the account changed, reopen it from **All accounts**.

Enve removes that reader’s memberships, votes, attendance and manual checkpoints. Their posts in surviving clubs are attributed to **Former reader**. The review shows counts without revealing the text of any posts. These controls apply to new removals and do not reassign clubs left without a host by earlier builds.

[Account removal on desktop](screenshots/ClubRemoval.png) · [Phone view](screenshots/ClubRemovalPhone.png)

## Run locally

Use Node.js 26 and FFmpeg. To compare duplicate PDFs, install Poppler utilities with `sudo apt install poppler-utils` or `brew install poppler` and restart the server. Check **Server health** for PDF comparison. The Docker image includes these tools. Reading PDFs works without them.

For [audiobook tag editing](#write-tags-and-artwork-to-audiobooks), the Docker image includes Mutagen. On a direct Node installation, use a system Python 3 with Mutagen or run the following from the server directory, then restart Enve.

```sh
python3 -m venv tools/generated/tags
tools/generated/tags/bin/python3 -m pip install mutagen==1.47.0
```

For optional server voices, install `espeak-ng` on the server’s PATH and restart Enve Library. For CBR and CB7 on a direct Node installation, install a C compiler, pkg-config and libarchive headers. On Debian or Ubuntu use `sudo apt install build-essential pkg-config libarchive-dev`. On macOS use Xcode Command Line Tools and `brew install pkgconf libarchive`. Skip the archive build below if you only need CBZ for comics. Building a source export requires the archive tools.

The server stores its catalog and accounts in SQLite. It serves managed uploads and can index media directly from your own folders. The browser EPUB reader is bundled from the pinned Readium packages. Run these commands from the folder containing this README.

```sh
npm ci --ignore-scripts
npm run build:archives
npm test
npm start
```

On a fresh install, read the code from `data/.enve-setup-code` in another terminal and create the first administrator in the browser. Then choose **Upload books**. The initial **Library** is ready for EPUB, PDF, CBZ, CBR, CB7, M4B, M4A, MP3, Opus, FLAC, OGG, AAC and WAV files. It also [converts DRM-free MOBI, AZW, AZW3 and FB2](#import-kindle-and-fictionbook-ebooks) to EPUB. Use **Administration → Libraries** to add libraries and **Accounts** to grant access. Enve indexes uploads as part of saving them. [Open the local service](http://127.0.0.1:8090)

For automated setup, supply both `ENVE_ADMIN_USERNAME` and `ENVE_ADMIN_PASSWORD` in the private Compose environment, or use `ENVE_ADMIN_PASSWORD_FILE` with a username on Node. Remove the bootstrap password from the environment after the first successful start and recreate the container with the same data volume. Your administrator signs in with the original password on subsequent launches.

Set `GRIMMORY_URL` only when running the Grimmory integration. It uses a separate database file in the data directory. Existing installations that relied on a default upstream address should set their actual address explicitly when continuing in that mode.

| Setting | Default | Purpose |
| --- | --- | --- |
| ENVE_ADMIN_USERNAME and ENVE_ADMIN_PASSWORD | Empty | Bootstrap credentials for the first administrator in standalone mode. For a direct Node launch, provide `ENVE_ADMIN_PASSWORD_FILE` to read the password from a private file. |
| ENVE_MEDIA_ROOTS | [] | Named directories that standalone administrators can browse and connect in the [library editor](#scan-an-existing-collection). |
| ENVE_LIBRARY_FOLDERS | [] | A JSON array mapping absolute source directories to standalone library IDs. Use paths visible to the server process. |
| ENVE_BOOKDROP_FOLDERS | [] | One read-only [inbox per participating library](#separate-inboxes-for-different-libraries). Leave the shared inbox unset. |
| ENVE_BOOKDROP_FOLDER | Empty | Shared, read-only [inbox for reviewed imports](#review-bookdrop-imports). |
| ENVE_SCAN_MINUTES | 0 | At 0, use manual scans, saved schedules or folder watches. Set 1–1440 for an initial scan at startup and periodic rescans. |
| GRIMMORY_URL | Empty | Optional Grimmory integration address. Omit the API suffix. |
| HOST and PORT | 127.0.0.1 and 8090 | Enve HTTP listener. Compose binds only the host loopback port. |
| PUBLIC_ORIGIN | Local HTTP origin | Set to the exact public HTTPS origin behind a reverse proxy. Enables secure cookies. |
| ENVE_BACKUP_DIR | Empty | Existing private directory for [standalone server backups](#back-up-and-restore-a-standalone-server). |
| DATA_DIR | ./data | Private SQLite database, managed catalog media, sessions, positions, activity, marks and clubs. |
| CLUB_BLOCKED_WORDS | Empty | Optional comma-separated words for club names and discussions. |
| ENVE_OIDC_ISSUER | Empty | Standalone OpenID Connect issuer. Use the exact HTTPS issuer, including any path. |
| ENVE_OIDC_CLIENT_ID | Empty | Client ID registered with that issuer for Enve Library. |
| ENVE_OIDC_CLIENT_SECRET_FILE | Empty | Private file containing the client secret. Omit for public clients with PKCE. |
| ENVE_OIDC_AUTHORIZATION_ENDPOINT | Empty | HTTPS authorization endpoint for the identity provider configured in Grimmory. |
| ENVE_PODCAST_ORIGINS | Empty | Optional comma-separated origins for trusted podcast hosts outside public HTTPS, such as `http://podcasts.lan:8070`. Include the scheme and any nondefault port. Omit paths and trailing slashes. All accounts with podcast access can request feeds on these hosts. |
| ENVE_PLUGIN_ORIGINS | Empty | Comma-separated HTTP or HTTPS origins for plugin services, including nondefault ports. Set the service path when adding the plugin in Enve. |
| ENVE_PLUGIN_SECRET | Empty | Secret that protects stored plugin authorization headers. Generate at least 32 random characters and retain the same value with your backup. |
| ENVE_ACQUISITION_CONFIG | Empty | Path to the server-only JSON file that configures indexers, download clients and library destinations. |

For a phone, use a trusted HTTPS reverse proxy with a dedicated origin, forward Authorization and Range, and set PUBLIC_ORIGIN to that origin without a trailing slash. In **Enve Book Player → Add Source → Enve Library**, enter the public origin and sign in. Keep the upstream address private. Use TLS or a private local connection between services. Do not expose the development listener to the public internet.

### Review administrative activity

Open **Administration → Activity** on a standalone server. Filter by type and outcome, use **Older** and **Newer** to page through events, or choose **Refresh** for the latest requests. You can review sign-ins, account and library changes, backup requests, access keys, and selected metadata and plugin settings. For background jobs, a successful request means the server accepted it. Check **Server health** or **Backups** for the final result.

Only administrators can see the log. Each entry stores the time, action, outcome and applicable account or library IDs. Enve looks up the current username when you open the log. Failed sign-ins stay anonymous. The log excludes submitted usernames, IP addresses, credentials, folder paths, book titles and reading history.

Activity starts when you install this version. The server shows up to 20,000 events from the last 90 days and prunes expired entries at startup and on writes. At most 2,000 failures can occupy the log. Administrators can see when readers change their own password, access keys or single sign-on links. The log lives in the server database and can change when you restore a backup. It provides a best-effort record of requests that reached the relevant handlers.

### Check server health

In **Administration → Server health**, choose **Refresh** to check available space, media tools, library folders and background work. The screen lists issues first, with 25 jobs per page. Only standalone administrators can open it.

[Server health on desktop](screenshots/ServerHealth.png) · [Phone view](screenshots/ServerHealthPhone.png)

- Storage shows free space for the data directory and configured backup directory. Both can share a disk. Low space means less than 5% free and less than 5 GiB available. A full disk and an unavailable folder have separate warnings.
- Tools show whether the server detected FFmpeg and FFprobe, comic archive support and server speech at startup. Restart after changing tools.
- Check the source mount before retrying an unavailable scan. **Scan library** reads one library. **Run scan** runs the named scheduled task once. Neither action changes its schedule.
- Provider status comes from the last connection check. Open **Plugins** to retest after updating credentials. Opening Server health makes no external provider requests.
- Backup work, metadata sidecars and the current administrator’s most recent 50 metadata jobs supply status and review links. Jobs requiring attention or still active appear in the metadata list. Review request history and the downloader before retrying an unconfirmed transfer. Server health never resubmits a request.

### Upgrade a standalone server

The first versioned database upgrade preserves existing club and reading IDs. New clubs and reads cannot reuse IDs freed by closing a club. The server refuses a standalone database with a higher version than it supports.

1. Keep the previous image or source checkout and a copy of its configuration. Stop new activity and use the previous build to [create and verify a backup](#back-up-and-restore-a-standalone-server). Protect the external files listed there separately.
2. Stop the previous server. With the new code, run `node tools/upgrade.mjs /path/to/data` against the directory containing `library-native.sqlite`. The check uses a private temporary copy and reports the old and new versions and row counts. Allow temporary space for the database and its journal. This check covers the schema. Use backup verification for media integrity.
3. For the supplied Compose setup, the equivalent commands after preserving the previous image are below. Start the new service only after a successful check.

```sh
docker compose stop library
docker compose build library
docker compose run --rm --no-deps library node tools/upgrade.mjs /app/data
```

4. Start with `docker compose up -d library`. The server applies the schema change in a transaction before serving requests. If interrupted during this step, restart with the same build. Check a restricted account, a book download, a saved position and a club discussion before reopening access.
5. To roll back, stop the new service. Use the **previous** build to restore its verified pre-upgrade snapshot to a **fresh** data directory. Point the previous build at that restored directory and the original external mounts. Keep the upgraded directory separate. Changes after the snapshot are absent from the restored copy.

### Back up and restore a standalone server

Set `ENVE_BACKUP_DIR` to an existing, private directory outside the data, scan, media and BookDrop folders. Use another disk when possible. Give the service account read and write access. For Compose, add a mount in `compose.override.yaml` and restart the service.

```yaml
services:
  library:
    environment:
      ENVE_BACKUP_DIR: /snapshots
    volumes:
      - /srv/enve-backups:/snapshots
```

Open **Administration → Backups → Back up now**. You can keep using the library while Enve takes a consistent SQLite snapshot. It copies each managed file once per snapshot, including each track in multi-file audiobooks. Allow room for a full copy every time. Enve checks database integrity and compares the copied files with their SHA-256 fingerprints. Use **Verify again** after moving or repairing storage.

[![Backups, daily schedule and verified snapshots in Administration](screenshots/Backups.png)](screenshots/Backups.png)

[Daily backup on a narrow screen](screenshots/BackupsPhone.png) · [Snapshot history](screenshots/BackupHistoryPhone.png)

Choose a daily hour in UTC and keep 1–30 scheduled copies. Enve catches up once after a missed run. A successful scheduled backup can remove older verified scheduled copies in that folder. Manual copies and failed verifications are kept for the operator to review. The browser lists the 25 newest snapshots recorded by this installation. Copy the ID to find a snapshot’s directory. Cancellation can take until the current SQLite operation finishes.

**Keep snapshots private.** They contain password hashes, private notes, activity, clubs, saved settings and potentially sensitive feed links. They are stored unencrypted. Use protected storage and keep another copy off the server. The web interface cannot download or restore them.

Back up the following separately.

- Original files in scanned directories, BookDrop inboxes and downloader folders
- Server configuration, environment variables and secret files, including the original `ENVE_PLUGIN_SECRET`
- Any customized sidecars or podcast downloads you want to retain. Enve can regenerate enabled sidecars and redownload available episodes.

#### Verify and restore

Use a trusted snapshot with the matching Enve Library version. Replace `SNAPSHOT_ID` with its directory name. The destination’s parent must be writable and the destination itself must not exist.

```sh
node tools/backup.mjs verify /snapshots/SNAPSHOT_ID
node tools/backup.mjs restore /snapshots/SNAPSHOT_ID /recovery/library
```

With the Compose mount above, prepare a writable recovery directory on the host and use the packaged tool.

```sh
docker compose run --rm --no-deps library node tools/backup.mjs verify /snapshots/SNAPSHOT_ID
docker compose run --rm --no-deps -v /srv/enve-recovery:/recovery library node tools/backup.mjs restore /snapshots/SNAPSHOT_ID /recovery/library
```

Restore verifies the database and managed files before publishing the recovered directory. Keep the original data volume. Stop the old server before switching traffic. Set `DATA_DIR` to the new directory or mount it at `/app/data` in the container. Restore the original source mounts and configuration, then sign in with a snapshot administrator account and rescan. Review changes to accounts and permissions made since the backup.

Check a managed book, a scanned title and a private resume point. Configure SMTP providers again, link single sign-on accounts, reconnect clients, regenerate API keys, device keys, feed links and club invitations, and review pending downloads and podcast automation. The recovered server starts with its backup schedule off. Enable it again after validating the copy.

### Scan an existing collection

#### Connect folders in the browser

The server operator chooses which locations administrators can browse. Mount only the media you want them to see. For example, add this to `compose.override.yaml` next to `compose.yaml`.

```yaml
services:
  library:
    volumes:
      - /srv/collection:/media:ro
    environment:
      ENVE_MEDIA_ROOTS: '[{"name":"Home archive","path":"/media"}]'
```

Apply mount changes with `docker compose up -d`. Open **Administration → Libraries**, select a saved library and choose **Add folder**. Browse to a folder, choose whether to watch it and select **Connect**. Enve indexes the folder immediately. From then on, switching watches, adding subfolders in other locations and disconnecting folders require no restart.

Only administrators can browse approved roots. Enve shows their labels and relative folders, skips hidden folders and symbolic links, and rejects overlapping assignments across libraries. Keep approved roots separate from each other, BookDrop and Enve data. You can connect up to 128 folders across all libraries, including fixed assignments.

**Disconnect** hides that folder's books from the catalog. The files, metadata and reading history remain intact. Reconnect the same location to the same library to recover unchanged books. Removing an approved root from the server configuration disables its assignments on restart. You can still disconnect them.

[Source folders](screenshots/NativeFolders.png) · [Folder picker](screenshots/NativeFolderPicker.png) · [Narrow layout](screenshots/NativeFoldersPhone.png)

#### Fixed assignments

To manage assignments in the deployment configuration, look up the numeric ID under **Administration → Libraries**. The initial Library has ID 1 on a new installation. Add a `compose.override.yaml` next to `compose.yaml`, adjusting the two host paths for your collection.

```yaml
services:
  library:
    volumes:
      - /srv/books:/media/books:ro
      - /srv/audiobooks:/media/audio:ro
    environment:
      ENVE_LIBRARY_FOLDERS: '[{"libraryId":1,"path":"/media/books","watch":true},{"libraryId":1,"path":"/media/audio","watch":true}]'
      ENVE_SCAN_MINUTES: "60"
```

Run `docker compose up -d` to apply the mapping. Choose **Scan libraries** in the library menu to start a scan or check its last result. Administrators and library managers can scan their assigned libraries. Only the server operator can change these fixed assignments. They appear as read-only rows in the browser. Keep the directories separate from each other and from Enve's data volume. Scans skip hidden entries and symbolic links.

[Scan results on desktop](screenshots/LibraryScan.png) · [File errors on a phone-sized screen](screenshots/LibraryScanPhone.png)

Set `"watch":true` on a source to scan at startup and after three seconds of quiet following a filesystem change. Enve watches up to 8,192 directories across all libraries. With a zero scan interval, watched libraries also rescan hourly. Keep periodic scans enabled for network shares that may miss change notifications. Each scan checks all configured folders for that library.

Enve reads EPUB, PDF, CBZ, CBR, CB7 and the audio formats listed above in place. For a multi-file audiobook, put consecutively numbered tracks in their own subfolder. For multiple discs, use a folder per book with `Disc 1/01.mp3`, `Disc 2/01.mp3` and so on. Enve can group up to 500 ordered tracks. M4Bs remain separate books by default. To group them, add a track playlist or use **Upload books → Upload audio tracks as one audiobook** and check their order. Keep separate titles in their own folders. Enve flags missing or repeated track numbers and checks embedded track and disc totals. If filenames do not establish an order, scans and BookDrop use matching album tags, compatible author credits and consecutive track numbers. Disc tags can restart track numbering on each disc or count through the entire book. Existing standalone recordings stay separate.

Wait for downloads to finish before scanning. Enve holds a track folder when it sees an unfinished audio file such as `03.mp3.part` or `03.flac.!qB`. Finish the copy and rescan. Enve reads embedded audio tags, chapters and cover art when available.

#### Protect a network share

A disconnected NAS can leave a readable folder behind. To distinguish that folder from the real share, put a regular file named `.enve-mount` at the top of the source folder on the share. Give it one line of text, such as `fiction-audio`. Set the same `mountId` on that entry in `ENVE_LIBRARY_FOLDERS`.

```json
[{"libraryId":1,"path":"/media/audio","mountId":"fiction-audio","watch":true}]
```

Use a distinct ID per source with 1–128 ASCII letters, digits, dots, underscores or hyphens. Enve reads the marker without writing to the share. The ID identifies a folder and should contain no secrets. Browser-connected folders and fixed folders without an ID do not require markers.

Enve checks every folder before scanning a library and checks directory identities again before marking books missing. If the marker is missing or wrong, the folder shows as unavailable and Enve refuses new reads from it. Restore the share and use **Scan now**. Watched libraries retry a failed mount check up to five times with increasing delays before relying on scheduled scans. A failed scan can retain individual books indexed before an interruption.

#### Exclude folders from scans

Place an empty regular file named `.ignore` inside a subfolder of a library or BookDrop folder. Enve skips that folder and its descendants, including ebooks, audio, playlists and artwork. This follows Audiobookshelf’s folder convention. Marker contents are never read. Markers at the configured root, symbolic links and directories named `.ignore` have no effect. Enve also skips nested `@eaDir` and `#recycle` directories.

For a multi-disc book, mark the book folder. Excluding one disc holds the grouped recording to prevent an incomplete import. A successful library scan hides previously indexed copies from excluded folders. Remove the marker and rescan to restore unchanged editions with their reading history. Watched libraries detect marker changes. On network shares, run a manual scan if filesystem notifications are unavailable.

BookDrop checks markers again during preview and import. Rescan the inbox to refresh the queue. Already imported managed copies remain in the library. Use account permissions for access control. Scan exclusions only affect what Enve indexes.

#### Order an audiobook with a playlist

Put one UTF-8 `.m3u` or `.m3u8` file in a dedicated audiobook folder under a library or BookDrop root. List each audio file once in listening order. For example, a file named `Voyage/order.m3u8` could contain

```text
#EXTM3U
#EXTINF:87,Prologue
Disc 1/Prologue.mp3
Disc 1/The crossing.mp3
Disc 2/Landfall.mp3
```

The list takes precedence over filename and tag order. Use relative filenames with matching capitalization, optionally inside numbered disc folders. Enve checks against the files it found locally and never fetches links. Playlists at the library or inbox root are ignored. The limits are 256 KiB per playlist and 500 tracks. Multiple playlists, missing or repeated tracks, absolute paths, streams and unlisted audio files hold the book for review. Correct the files and rescan. If you change a playlist after a BookDrop preview, rescan and preview again.

Optional `#EXTINF` lengths are in seconds. Enve flags a track that falls short by more than both two seconds and 5%. Check the recording and the stated length before retrying. Without a length, the playlist can still identify a missing final file.

For browser uploads, choose **Upload audio tracks as one audiobook** and select the folder or select the playlist and audio files together. Check or adjust the order before submitting. The browser sends the ordered tracks and any declared durations. Resuming an unfinished upload uses the saved order.

#### Incomplete audiobook files

Folder scans, BookDrop and managed uploads check for signs of a cut-off file even on the first import. Enve checks declared MP4 and WAV sizes, Ogg end pages, FLAC endings and MP3 or raw AAC frame boundaries. For MP3 it also checks the encoded byte count when available. If a track in an ordered audiobook fails, Enve holds the whole book. Other books can still import.

Finish or replace the affected file, then rescan. For a combined browser upload, choose **Discard partial upload**, select the complete tracks and upload again. The original files stay on your computer. A clean cut between complete frames can go undetected when a recording has no reliable length information.

#### Add tracks to a scanned audiobook

Put new tracks after the last track in the same folder or playlist, then rescan. Enve checks the existing paths, order, file hashes and durations. When they still match, it keeps the book ID, metadata, private bookmarks, chapter edits and each reader’s elapsed time. Someone who reached the former end can continue at the start of the first new track. Progress percentages reflect the longer recording.

Clients on servers advertising `scanned-audio-append-v1` should reload the manifest and playback state after a rescan. An old manifest can no longer save a position. Replacing a track or inserting one before the old end creates a separate edition. Enve leaves combined copies and previously separate recordings out of automatic expansion.

If only part of a previously indexed audiobook remains at the same paths, Enve keeps its catalog entry and reports missing tracks. Restore the full set and scan again. Missing files cannot play until they return. To intentionally replace the book with a shorter edition, put the new edition in a different folder. Finish copying the book before adding its folder. On the first scan, Enve cannot detect a missing final track if the recording has no track totals or playlist.

Moving identical files within a library preserves the book ID, tags and saved positions after the next scan. Replacing a book with different content creates a separate edition. A completed scan hides missing titles and retains their records for recovery. An unavailable or completely empty previously indexed root stops removal so you can check the mount. Unreadable items appear in the scan report, with up to ten examples. Fix the source and scan again. Enve refuses to serve a changed file under its previous edition.

#### Review changed editions

After a successful scan, go to **Administration → Libraries**, open the library and expand **Changed editions** in the source folders section. **To review** compares earlier and current editions by location. Check the title, author, format, size, track count and catalog ID. For a multi-track book, the location identifies its first track. A moved file with unchanged content keeps its ID.

**Mark reviewed** moves a comparison to **Reviewed** for all administrators. **Restore for review** puts it back on the list. Neither action modifies a file, merges records or transfers anyone’s progress. To recover an earlier edition and its history, restore the original files to a scanned folder in that library and run **Scan now**. If the files changed again during review, scan again before deciding.

[Compare editions on desktop](screenshots/ChangedEditions.png) · [Reviewed audiobook on a phone](screenshots/ChangedEditionsPhone.png)

### Single sign-on

A standalone server can use one OpenID Connect provider. Enve manages the library accounts, permissions and sessions. Each reader chooses whether to link a provider account. Local password sign-in stays available.

1. Register Enve Library with your provider for the authorization code flow with S256 PKCE and the `openid profile` scopes. Register the exact browser redirect, for example `https://books.example.org/oauth2-callback`. To allow native clients, add `com.enve.library://oauth2-callback` to that same registration.
2. Set `PUBLIC_ORIGIN` to your library’s HTTPS origin, for example `https://books.example.org`. Set `ENVE_OIDC_ISSUER` to the provider’s issuer URL and `ENVE_OIDC_CLIENT_ID` to the registered client ID. Enve discovers the authorization, token and signing key endpoints automatically.
3. For a confidential client, set `ENVE_OIDC_CLIENT_SECRET_FILE` to a private file readable by the server. In Docker, mount it read-only and use the path inside the container. Restart Enve Library.
4. Sign in with your library password. Choose **Single sign-on** in the library menu, confirm your password and sign in with the provider. Check both accounts and select **Link account** within five minutes. Choose **Cancel** if either account is wrong.

[Review the accounts on desktop](screenshots/SingleSignOn.png) · [Phone layout](screenshots/SingleSignOnPhone.png)

Next time, choose **Single sign-on** on the sign-in screen. Enve checks the issuer and the provider’s stable account ID. Matching names or email addresses never creates an account or links one automatically.

**Disconnect** requires the current library password and ends all browser and app sessions for that reader. Device keys are managed separately. Changing your own password keeps the link. An administrator’s password reset removes it. After restoring a backup, readers must link their accounts again. If the issuer changes, sign in by password, disconnect the old account and link the new one.

**Optional Grimmory mode.** Configure the identity provider in Grimmory first. In the provider registration add the Enve browser callback at `PUBLIC_ORIGIN/oauth2-callback`. For native clients that support OIDC, register `com.enve.library://oauth2-callback` with the provider and in Grimmory's allowed native callbacks. Set `PUBLIC_ORIGIN` and `ENVE_OIDC_AUTHORIZATION_ENDPOINT` in the Enve Library environment. If Grimmory restricts allowed origins, include the Enve HTTPS origin there. Enve keeps the Grimmory tokens server-side and issues its own session after the callback.

### API keys

Give a catalog app or script access to **one library** without sharing your password. In standalone mode, administrators can grant **Create API keys** to individual readers. Open **API keys → New key**, name the app, choose the library and set a lifetime of 1–365 days. The default is 30 days. Confirm with your current Enve password and copy the key before closing the dialog.

[Desktop key manager](screenshots/ApiKeys.png) · [Phone layout](screenshots/ApiKeysPhone.png)

Keys allow browsing, search, tags, facets, series, covers and audiobook manifests. **Allow downloads** starts off and requires the account’s **Download books** permission. Turn it on for original files, individual comic pages, PDF documents and audio streaming. A key cannot edit the library or access private reading activity, account settings, collections or clubs. Enve Book Player continues to use a normal account session for sync.

Use the displayed API address over HTTPS. Supply the key as a bearer token in a header. Keep it out of URLs. With the address and key already set in your environment, these calls check access and find comics by penciller.

```sh
curl -fsS -H "Authorization: Bearer $ENVE_KEY" "$ENVE_API/auth/api-key"
curl -fsS -H "Authorization: Bearer $ENVE_KEY" -H 'Content-Type: application/json' \
  -d '{"format":"CBX","facets":{"penciller":"Em Lee"},"pagination":{"size":25}}' "$ENVE_API/books/query"
```

For a CBR, CBZ or CB7 issue, read `GET /books/{id}/files/{fileId}/pages` with download access. Use the returned version in `GET /books/{id}/files/{fileId}/pages/{version}/1` for the first page. A 412 response means the edition changed. Refresh its details before continuing. Use `GET /books/files/{fileId}/download` for the current archive.

Each account can have 16 unexpired keys, including paused keys. **Pause** temporarily blocks access. **Rotate** replaces a lost key immediately and keeps the same permissions and pause state. **Revoke** permanently disconnects it. Enve stores a digest and updates the last use time at most once a minute. Changing or resetting a password, removing library access or withdrawing permissions revokes affected keys. Restoring a backup requires new keys.

### Third-party readers

Open the library menu and choose **Reader connections**. Create a named key with your library password. Each device key expires after 30 days and can be revoked individually.

- **OPDS** uses the displayed catalog address, username and password in an OPDS 1.2 reader. The **Use OPDS** permission allows browsing. **Download books** is also required to fetch files. The feed includes individual ebooks, comics and single-file audiobooks. Revoke the key under **Reader connections** to disconnect a reader.
- **KOReader** uses the displayed sync address, username and password. In Enve Library, open the book and choose **Link to KOReader** for the matching edition. Select Binary or Filename to match the reader's document setting. Use a separate key for each reader. Pull the current position before your first upload and after reading elsewhere. Reopen **Link to KOReader** to see each matching method, last upload and device name. **Unlink** removes that connection and keeps your Enve reading position.
- **Kobo** uses a private setup line and Grimmory's Kobo shelf. Choose **Book format → Convert to KEPUB** in Reader connections or use the library’s conversion setting. Make a full download through the paired device. During sync, Enve maps the Kobo bookmark to a passage in the original EPUB. A browser page turn saves a short quote so the Kobo can find the corresponding span when it checks the library or requests that book's state.

KOReader and Readium can exchange PDF pages and EPUB passages. Enve matches a KOReader text position against the original chapter and saves the surrounding words in a Readium locator. A paired Kobo can pick up that passage when two-way sync is enabled and the matching KEPUB was delivered. If Enve cannot place an incoming passage, the original KOReader position stays available to KOReader and Enve resumes by percentage. If a newer Enve passage cannot be located unambiguously, the reader receives no position.

If an upload reports a conflict, pull progress again and compare positions. Each key tracks the latest position offered to it. Sync cannot tell which offline edit happened first if multiple readers share a key or a reader pulls a position and declines to apply it.

#### Browse Enve from KOReader

1. Open **Reader connections → KOReader sync**. Download the Enve plugin and extract it into KOReader’s plugins folder. Restart KOReader.
2. Select **Allow this key to browse my library and download permitted books** before creating a key. Existing sync keys retain their original access. Sign in with the new key under **Progress sync**.
3. Choose **Enve Library → Browse library**. Continue a book, search by title, author or series, browse recent additions or filter by library, collection, smart shelf or format.
4. Choose a book and an edition to download. The plugin uses KOReader’s download folder or last folder. It verifies and links the edition before offering to open it. Binary matching is recommended. Filename matching requires the original filename.

Browse **Authors**, **Series**, **Genres**, **Tags**, **Publishers** or **Languages** to find an exact match. Search within an index from its menu. A series opens in volume order. Open **Related books** on a book to follow an author, series, genre or publisher. Counts in the indexes include all formats available to your account. Book lists show the editions KOReader supports.

The menu above a book list offers **Sort books**, **Covers** and **Download several**. Covers and downloads use the currently loaded results, up to 240 books. Load more from the list to expand the selection. The gallery fetches only the visible page of thumbnails. Tap a cover to open the book details.

For offline reading, select books individually or use **Select all available**. Choose an edition manually when several are available. Confirm the batch to begin. The queue skips existing copies and unavailable books, stops between books on request and pauses after two consecutive failures. Use **Retry** to try the remaining books again.

If you close KOReader, open **Browse library → Unfinished downloads** with the same server and reader key. Review the selected editions and confirm to resume. A partially transferred book starts over. Enve checks access and the file version on each request. If an edition changed, select the new copy from the catalog.

The plugin keeps one queue per connection. Replacing unfinished items requires confirmation. Open the queue’s menu and choose **Discard queue** to forget the list while keeping downloaded files. After an unexpected shutdown, a hidden `.download.part` file can remain in the download folder. The plugin leaves it in place and retries in a separate folder.

#### Find books already on the reader

If you copied books over USB, Enve can recognize them even after a rename. Use the catalog key above with download permission and choose **Binary** matching under **Progress sync**.

1. Open **Enve Library → Browse library → Find books on device**. Choose a folder and confirm the scan.
2. Review the matches. Hold a row to compare your filename with the library edition. Tap the books you want or choose **Select all** from the menu.
3. Tap **Link** at the top of the list and confirm. You can stop between books. Unfinished books stay selected while the list is open.
4. Open **On device** to read linked or downloaded copies offline with the same key. If a copy moves or changes, scan its folder again.

The plugin sends file sizes and partial checksums. Filenames, paths and contents stay on the reader. It skips hidden files, symbolic links, KOReader settings folders and ambiguous matches. Each manual scan covers up to 1,024 supported files, 1,000 folders and 20,000 directory entries. Choose a smaller folder if the scan reaches a limit.

[![KOReader plugin download and catalog permission](screenshots/KOReaderDiscovery.png)](screenshots/KOReaderDiscovery.png)

[Phone layout](screenshots/KOReaderDiscoveryPhone.png)

#### Reading history

Open a book in Enve Library and choose **Reading history** to review reading and listening sessions. Each entry shows the source, start time, active duration and available progress.

[![Reading history on a book in Enve Library](screenshots/ReadingHistory.png)](screenshots/ReadingHistory.png)

[Phone layout](screenshots/ReadingHistoryPhone.png)

In KOReader, turn on **Reading statistics** and open a linked book. Choose **Enve Library → Sync reading history** or enable automatic history sync for this book. This uses the same Progress sync key without requiring catalog access. It reads saved page records for the open book. If the newest pages are missing, reopen the book after KOReader has saved its statistics.

Each run reads up to 2,000 records in batches of 200. Sync again to continue a large import. A gap longer than 30 minutes starts a new session. Sessions need at least 10 seconds of active time to appear. Repeated records and overlapping intervals count once for the same edition. History imports leave saved reading and listening positions unchanged.

#### KOReader highlights and notes

1. Open an EPUB and choose **Link to KOReader**. Link the matching edition and expand **Sync highlights and notes** to download the plugin.
2. Extract the ZIP into KOReader’s plugins directory. Check that `plugins/enve.koplugin/main.lua` exists, restart KOReader and enable the plugin. Sign in to Enve under **Progress sync**.
3. In Enve, enable **Highlights and notes** on the matching link. This shares the edition’s private highlights and notes with your paired KOReader clients. Each link starts with sharing off.
4. Open the book in KOReader and choose **Enve Library → Sync highlights and notes**. Optionally turn on automatic sync for this book. It runs while online after opening the book or changing a highlight.

[![KOReader plugin setup and sharing control](screenshots/KOReaderHighlights.png)](screenshots/KOReaderHighlights.png)

[Phone layout](screenshots/KOReaderHighlightsPhone.png) · [Plugin source](koreader/enve.koplugin/)

Use **Notebook → Highlights → Source → KOReader** to find imported notes. The plugin checks the selected passage before placing a highlight. If Enve cannot place a passage, it keeps the quote and note for review. An explicit deletion moves a highlight to Trash. A conflict preserves your local edit and the server’s version. Compare the notes before reconciling them. Turning off sharing leaves existing copies on both sides.

This plugin supports reflowable EPUB highlights. Send at most 4,096 characters of highlighted text or 4,000 characters of notes per mark. Longer entries are skipped. KOReader’s normal Progress sync works independently of this plugin.

#### Pair a Kobo over USB

1. Set `PUBLIC_ORIGIN` to an address your Kobo can reach over Wi-Fi. Open Enve at that address. A loopback address like `localhost` only works on the computer running the server.
2. In **Reader connections → Kobo sync**, choose your shelves, enter a name and library password, then create a key. Choose **Copy setup line**. If your browser blocks copying, select the line manually. Keep it private. Anyone with the line can sync as this device.
3. Connect the Kobo to your computer by USB. Show hidden files and back up `.kobo/Kobo/Kobo eReader.conf`. In a text editor, replace the `api_endpoint` line under `[OneStoreServices]` with the copied line. Keep just one entry.
4. Save, eject and sync over Wi-Fi. Choose **Refresh status** in Enve and check **Last sync**. To return to Kobo’s own endpoint, restore the original line and revoke the Enve key.

[![Private Kobo setup and renewal controls](screenshots/KoboConnect.png)](screenshots/KoboConnect.png)

[Phone layout](screenshots/KoboConnectPhone.png)

Before the 30-day key expires, choose **Renew** and confirm your library password. Renewal starts a fresh 30 days and keeps the same address, shelf selections and sync history. It requires a library password even if you usually sign in with SSO. If your key expired, create a new key and update the device over USB. Revoke a lost or exposed key immediately.

#### Kobo shelves, progress and highlights

In **Reader connections**, choose **Kobo** and open **Kobo shelves**. Select personal collections or smart shelves and choose **Save shelves**. At the next sync, all Kobos on that account receive the selected shelves and their primary EPUBs. A book in two selected shelves stays until it leaves both. Clearing your choices removes the books Enve added and keeps books that were already on the Kobo shelf. You can select up to 50 collections and 50 smart shelves. If the combined scan takes more than 250 pages of 100 books, including the Kobo shelf, narrow your selection and sync again.

Open **Highlights & notes** to choose whether to send private Enve highlights, notes and bookmarks to your paired Kobos. Sharing starts off. Enve imports marks from matching KEPUBs automatically, with a Kobo label in **Saved marks**. Turning sharing off later stops new marks from going out. Edits and deletions still sync for marks already linked to a device. Each device acknowledges its own copy. If a passage cannot be matched safely, the server skips a new outbound mark or rejects the incoming batch.

[View Kobo sharing settings](screenshots/KoboSharing.png) · [View imported marks in the reader](screenshots/KoboMarksPhone.png)

Open **Progress & status** to choose how Kobo reading affects your account. Both options start on.

- **Share my reading position** lets Enve and Kobo exchange newer positions. Turn this off to keep a separate place on Kobo. Grimmory still saves the Kobo bookmark.
- **Update reading status** marks a book as Reading at 1% and Read at 99% by default. Change either percentage in steps of 0.1. The Read percentage must be higher. This option works even with position sharing off. A late finish counts toward the year reported by the device. Titles marked Read, On hold, Abandoned or Skimmed keep their status.

These choices apply to every Kobo paired with your account. Highlight sharing, listening position and session tracking have their own rules.

[Progress controls on desktop](screenshots/KoboProgress.png) · [Progress controls on a phone](screenshots/KoboProgressPhone.png)

Use a separate key for each Kobo. **Rename** changes the label shown in Enve, including the activity log. The device keeps its sync address. **Last sync** records the most recent completed sync response. It survives server restarts and stays visible when the activity log rolls over. Enve retains the latest 50,000 cover references per paired reader and checks current book access for each request. Revoking the key removes those references.

When Enve detects a different edition or a change between EPUB and KEPUB on a full download, **Reader connections → Kobo sync → Replaced books** lists the book and the device. Progress and highlight sync pause for that pair. Check that the previous copy is gone and the new one opens on that Kobo, confirm it in Enve, then sync again. A newer replacement requires its own confirmation. First downloads and repeat downloads of the same copy need no action.

[Check a replacement on desktop](screenshots/KoboReplacement.png) · [Check a replacement on a phone](screenshots/KoboReplacementPhone.png)

#### Choose the file your Kobo receives

Open **Reader connections → Kobo sync → Book format**. This setting applies to your account’s Kobo readers. Enve Book Player continues to receive the library file.

- **Follow library setting** uses the catalog server’s conversion settings. This is the default.
- **Original EPUB** delivers the source file. Accurate passage matching requires a KEPUB.
- **Convert to KEPUB** runs kepubify inside Enve Library. Choose a limit from 1 to 100 MiB, initially 24 MiB. **Force hyphenation** adds hyphenation rules. Leave it off to keep the book’s own styles. Fixed-layout EPUBs, oversized books and failed conversions use the original file.

Before saving, check how many downloaded copies may be affected. Sync each Kobo to receive updated offers for books still on its shelf. The service tracks each device separately. A change in format or passage mapping may require confirmation in **Replaced books** after a full download. If the Kobo keeps opening the old copy, sync any outstanding reading activity before replacing the download.

Enve prepares conversions on download. A sync offer uses the catalog’s source size and expected format. The actual file can be a different size or fall back to EPUB. Enve keeps up to 64 MiB of converted content in memory across accounts, keyed by account, edition, source digest and hyphenation. A restart clears this cache. The 24 MiB passage indexing limit still applies to the resulting KEPUB.

[Book format on desktop](screenshots/KoboDelivery.png) · [Book format on a phone](screenshots/KoboDeliveryPhone.png)

#### Kobo Store purchases and Kobo Plus

In **Reader connections → Kobo sync**, select **Kobo Store purchases & Kobo Plus** for the e-reader you want to use. Sync that Kobo, then choose **Refresh status** in Enve. Each device starts with this option off. Kobo decides which titles the signed-in account can access.

Enabling the option lets Enve relay that device’s Kobo authorization and Store requests to Kobo over HTTPS. Use a trusted HTTPS origin for Enve. Enve sends its library pages first, then combines Store changes with the last local page. If the Store is unavailable, local sync can still finish. Sync again to retry. Turning the option off clears the stored Store cursor and status for that device. It does not send a request to delete purchases.

[Kobo Store settings on desktop](screenshots/KoboStore.png) · [Kobo Store settings on a phone](screenshots/KoboStorePhone.png)

This workflow has been tested with simulated Store responses. Real Kobo sign-in, purchases, subscription downloads and physical e-reader behavior still need verification.

#### Reading activity and delivery

For titles downloaded from your Kobo shelf, Enve records reading sessions and personal ratings when the device reports them. Reading time stays separate from listening time. Replaying the same session does not add time twice. A zero-star rating clears your rating.

Open **Kobo sync history** to see the last 30 requests across your active Kobo keys. It includes sync pages, downloads, position updates, activity and mark requests. An OK result means the server answered successfully. It cannot tell you whether the device installed the download. Choose a Kobo to see its requests, then select **Failures only** to look for interrupted downloads or rejected updates. Each failure includes a suggested check based on the response status. Refresh the list after syncing. Enve keeps the last 30 requests and last 30 failures per device. Revoking a device key removes its history.

[Kobo troubleshooting on desktop](screenshots/KoboFailures.png) · [Kobo troubleshooting on a phone](screenshots/KoboFailuresPhone.png)

For Kobo passage matching, Enve records the delivered span IDs, text offsets and chapter digests for each paired device. It compares the current EPUB text with the delivered chapter before placing a quote. An ambiguous match falls back to chapter progress or the book percentage. Exact matching requires a single primary EPUB and a complete KEPUB transfer. The indexer processes two transfers at a time, up to 24 MiB per archive, 24 MiB of expanded chapter data and 2 MiB per chapter. Larger books can still download. Re-download books paired before this feature to build their maps.

### Explore reading and listening activity

From **Hearth → Reading and listening**, choose **Explore activity**. Compare the last 7, 30, 90 or 365 days with the preceding period of the same length. Today counts, even if you haven’t opened a book yet. A day with both reading and listening counts as one active day. Reports use your browser’s time zone and include only your sessions on books you can still access.

[![A 90-day activity comparison showing November’s calendar and six genres](screenshots/ActivityCalendar.png)](screenshots/ActivityCalendar.png)

Each day shows reading on top and listening below. Stronger color means more time. Select a date for exact totals. Use the arrow keys to move by day or week and Page Up or Page Down to change months. Choose **Reading** or **Listening** to focus the charts on one format. The summary and selected day still show both.

**Genre trends** splits each book’s time evenly across its current genres. For example, an hour with a book tagged Mystery and Fantasy adds 30 minutes to each. Enve shows the 12 most active genres across both periods, groups the rest under **Other genres** and keeps **Unclassified** separate.

**When you read and listen** shows your busiest hour and three-hour stretch. The weekday chart averages all occurrences of each day, including quiet days. **Finished books** counts each finish, including rereads, even without a timed session. It always shows all formats. A dashed outline marks a month that falls partly outside the selected period.

[Phone calendar](screenshots/ActivityCalendarPhone.png) · [Genre comparison](screenshots/GenreTrendsPhone.png) · [Reading patterns](screenshots/ReadingPatterns.png) · [Phone charts](screenshots/ReadingPatternsPhone.png) · [Monthly finishes](screenshots/MonthlyFinishesPhone.png)

Screenshots use real books with sample genres, sessions and finishes.

### Narrators

Open an audiobook and choose **Edit catalog metadata**. Enter each narrator on a separate line in billing order. A comma within a name stays part of the name. Select **Protect metadata fields → Narrators** to keep this list during imports. You can still edit it directly.

Standalone scans combine credits across tracks in playback order and keep the first spelling of a repeated name. Within a tag, separate names with semicolons or line breaks. Enve looks for narrator tags first and uses the composer tag when they are missing. Discover can filter by each narrator independently.

[Audiobook details](screenshots/Narrators.png) · [Editing credits at phone width](screenshots/NarratorsPhone.png)

### Collection playlists

Open **Collections**, select one you own and choose **Playlist**. Use **Up**, **Down** or **Move** to change the order, including across pages. **Repeat** places a second entry after the first. **Remove** takes out one occurrence. Removing the last occurrence also removes the book from the collection. Your library files stay in place.

Choose **Play** on an audiobook. The browser skips non-audio entries and advances after the last track. It resumes unfinished recordings and starts completed ones again. If the playlist or access changes, reopen the list to choose where to continue. Only the owner can see the sequence. A shared collection still shows other readers its ordinary book list. The Kobo sync collection is excluded.

To move a playlist, export **JSON** with **Collection context**. Import into a new private collection to keep the sequence. The same option works with live Audiobookshelf and backup playlists. A playlist supports 5,000 entries and a transfer supports 20,000 entries across playlists.

### Audiobook chapters and listening history

Open a book and choose **Edit chapters** with a catalog editor or administrator account. Rename chapters, add one with **+**, remove one with **×**, or choose **Generate from tracks**. The first chapter starts at zero. Enter later times as hours, minutes, seconds and milliseconds, for example `1:02:03.500`.

Saving updates the shared chapter list for this audio edition. Listening positions and bookmarks stay at the same time. **Restore original** in the chapter editor brings back the list from import. To change the downloaded files, an administrator can [write the saved chapters to the tracks](#write-tags-and-artwork-to-audiobooks). If someone else saved changes, **Load latest chapters** replaces your draft. Start a fresh M4B export after editing to include the new list.

[Chapter editor on desktop](screenshots/AudiobookChapters.png) · [Chapter editor on a phone](screenshots/AudiobookChaptersPhone.png)

#### Transfer chapter files

Open **Edit chapters → Import chapters** on the destination audiobook. Select an Audiobookshelf `metadata.json`, a JSON array of chapter objects with `title`, `start` and optional `end` in seconds, or a single-file CUE sheet. Use UTF-8 text up to 2 MiB. CUE timing comes from each audio track’s INDEX 01 at 75 frames per second. The browser never opens the file named inside a CUE sheet.

Check the preview against this edition. Up to 2,000 chapters can start at increasing times from zero. If the last end time differs from the recording by more than two seconds, Enve disables **Use names & times**. **Use names only** keeps the draft’s start times when the counts match. Only **Save chapters** sends titles and times to the server.

**Export chapters** downloads the current draft as `chapters.json`, including unsaved edits. The file contains an Audiobookshelf-compatible chapters array with end times calculated from the next start or the recording length. Keep it separate from your original metadata file.

#### Find chapters for an audiobook

1. In **Administration → Metadata**, choose the library under **Apply to**. Check **Let editors look up chapters on Audnexus** and select **Save priority**. Each standalone library starts with lookup off.
2. Open **Edit chapters → Find chapters**. Check the Audible audiobook ASIN and store region, then select **Search**. Enve sends those two details to [Audnexus](https://audnex.us/) and can reuse a successful result for an hour. Searching leaves the catalog ASIN unchanged.
3. Compare the runtime and chapter names with your recording. If Audnexus supplies the length of publisher credits, you can preview the list without them. Enve adjusts the marker times in the draft and leaves the audio intact.
4. **Use names only** keeps your start times when the counts match. **Use names & times** requires confirmed times, a runtime within two seconds and every marker inside your audio. Check the performance and chapter order even when the lengths agree.
5. Edit the draft and choose **Save chapters** or **Cancel**. Everyone with access to the audiobook sees saved changes.

[![The editor flags an Audible edition longer than the LibriVox recording of Alice in Wonderland](screenshots/ChapterLookup.png)](screenshots/ChapterLookup.png)

[Compare editions on a phone](screenshots/ChapterLookupPhone.png)

#### Listening history

Open **Reading history** on a book to see listening time and the percentage reached. The browser sends updates every 20 seconds during playback and when playback pauses. Skipping forward starts a new interval so the skipped time does not count toward listening.

### Podcasts

Open **Listen → Podcasts → Find podcasts**. Choose a region and search by show, topic or publisher. Select **Preview** to read the description and see up to five recent episodes. The directory may list a larger back catalog than the publisher currently offers. **Subscribe** adds the available feed to your account. **Open** returns to a show you already follow. Searching keeps the current episode playing.

[![Previewing NPR’s Planet Money in Listen](screenshots/PodcastDiscovery.png)](screenshots/PodcastDiscovery.png)

[Preview on a phone](screenshots/PodcastDiscoveryPhone.png) · [Episodes on desktop](screenshots/PodcastEpisodes.png) · [Episodes on a phone](screenshots/PodcastEpisodesPhone.png)

Search sends the words and chosen region to [Apple’s Search API](https://performance-partners.apple.com/search-api) when you submit the form. Preview and Subscribe contact the publisher through Enve. To skip Apple or use a private feed, paste its RSS or Atom URL into **My podcasts** and choose **Subscribe**. Keep private links out of search.

Your subscriptions and listening positions are private to your account. Access requires download permission or an administrator account. Demo accounts cannot subscribe.

Search episode titles and notes, filter for unplayed episodes, or mark one played. Skip back 15 seconds, jump ahead 30 seconds or change playback speed. Enve saves your place every 15 seconds and on pause. Leaving Podcasts stops playback. If another session changes your position, **Reload** picks up its saved position.

**Refresh** checks for new episodes. Opening the first page also checks if the last successful update was at least an hour ago. Enve keeps the existing list when a feed is temporarily unavailable. **Download** saves a file to your browser.

Open **Automatic downloads** on a show to schedule checks from hourly to weekly. Choose how many new episodes Enve can save on each check, or choose **None, check only**. Use your local library password to authorize background checks for up to 30 days. You can renew before it expires. The schedule checks your account’s download permission and pauses if access ends. Temporary failures retry sooner than the next scheduled check.

Episodes marked **On server** play and download through the same links, including when the publisher is offline. Limit how many copies Enve keeps per show. Losing a cached copy leaves the episode and your playback progress in the list. Turning off the schedule keeps current copies. **Remove** deletes the subscription, its audio copies and saved progress for your account.

Enve accepts public HTTPS feeds and audio by default. Protect the database and backups because feed and episode URLs can contain private keys. Each account can follow 100 shows. Each refresh reads up to 6 MiB and indexes the newest 2,000 supported episodes. A show can retain 10,000 episode records. Publisher streams can be up to 1 GiB. Background downloads are limited to 128 MiB per episode, 512 MiB per account and 2 GiB per server. Enve reserves the last 256 MiB of available disk space for other service operations. It stores copies under `podcast-audio` in `DATA_DIR`.

[Schedule settings on desktop](screenshots/PodcastAutomation.png) · [Schedule settings on a phone](screenshots/PodcastAutomationPhone.png)

### Share audio as hosted RSS

Administrators can publish audiobooks, collections, a series within a library, or podcast episodes saved on the server. Set `PUBLIC_ORIGIN` to the Enve address that listeners can reach. An administrator with a local library password can choose **Share as RSS** on an audiobook or podcast, **Share collection audio** on an owned collection, or **Share series audio** after selecting a library in **Series**.

Choose a title and a lifespan of 1–30 days. Copy the link when Enve displays it, then add it to a podcast or RSS app. Anyone with the link and access to your Enve address can download the audio until the link expires or is revoked. Use HTTPS when sharing outside your local network.

[Share an audiobook on desktop](screenshots/HostedAudio.png) · [Phone layout](screenshots/HostedAudioPhone.png)

Audio is served in its original format. Multi-track audiobooks expose one item per track. A grouped feed supports up to 30 audiobooks and 300 tracks. Collections and series follow their current membership. Reduce the group if it grows beyond the feed limits. Podcast feeds include saved episodes as long as those copies remain on the server. RSS listening doesn’t update Enve progress.

Open **Administration → Hosted RSS feeds** to see expiration dates or revoke a feed. Feed owners can renew the current link or rotate it. Rotation immediately invalidates both the old feed URL and any audio URLs it issued. If you lose the link, rotate it to get a new one. A share also stops when its granting account loses administrator access or can no longer access the source. [Audiobookshelf public shares](https://audiobookshelf.org/docs/documentation/libraries/common-content/public-shares/) · [RSS 2.0 specification](https://www.rssboard.org/rss-specification)

[Manage hosted feeds on desktop](screenshots/HostedRSSManager.png) · [Create a feed on a phone](screenshots/HostedRSSPhone.png)

### Listening history across your libraries

Open **Listen → Listening history** to see how much you listened, your busiest days and hours, your longest streak and your top ten titles. Choose a week, 30 days, 90 days or a year. The arrows move by one period. The date picker sets the last day. The yearly chart groups days into weeks.

Search by title or author, choose a library or select a playback source to filter the whole page. Sort individual sessions by time or duration. Select a title to open its player. **CSV** and **JSON** download all matching sessions across pages. You only see sessions for books your account can still access.

[Listening history on desktop](screenshots/ListeningHistory.png) · [Listening history on a phone](screenshots/ListeningHistoryPhone.png)

Enve counts the active seconds reported from each session’s start, up to 24 hours per session. It counts updates to the same session once. Separate sessions add together even when they overlap. Totals include only the portion inside the selected local dates. Each exported session includes both its reported duration (`durationSeconds`) and the time inside the period (`seconds`).

### Audiobook exports

Enve prepares one M4B export at a time. Each job supports up to 500 tracks, 50 hours of audio and 6 GiB of source files. Enve uses the catalog's chapter markers, or the track boundaries when a multi-track book has none. Keep the export dialog open during preparation. You can reopen it to rejoin the same job within 10 minutes. Downloading consumes the prepared file. A server restart clears unclaimed jobs.

[Audiobook export on a phone](screenshots/AudiobookExportPhone.png)

### Import Kindle and FictionBook ebooks

Add a DRM-free MOBI, AZW, AZW3 or FB2 file through **Upload books**, BookDrop or a scanned folder on a standalone server. Enve creates a local EPUB for Readium and keeps the original. Open the book and choose **Read**. Under **Downloads**, choose **Download** for the EPUB or **Original MOBI** (or the corresponding format) for the source file.

[Upload a MOBI](screenshots/EbookUploadPhone.png) · [Choose a download for *War and Peace*](screenshots/EbookImport.png) · [Read the converted book](screenshots/EbookImportPhone.png)

Each input can be up to 64 MiB. Extract zipped FB2 books first. Encrypted books and Kindle Print Replica editions are unsupported. Older Kindle books can lose custom formatting during conversion. Reserve space for the EPUB and, for uploads, the original. Scanned originals stay in your folder. Keep that folder mounted and back it up separately.

For clients, check for `ebook-conversion-v1` in server discovery and `conversion.formats` and `conversion.maxBytes` on the upload destination. The catalog returns `epub` with `sourceFormat` and `sourceFilename`. Use the regular EPUB download and Readium locator APIs. Add `?original=true` to `GET /api/v1/books/files/{fileId}/download` to request the source with download permission.

### Upload and administer the library

Open **Upload books** in the library menu, choose a destination and select one or more files. In standalone mode Enve stores each upload in managed storage and adds it to the catalog immediately. The limit is 8 GiB per file, or 64 MiB for ebook conversion. Reserve space for two concurrent uploads. When using a reverse proxy, configure its body size and timeouts for your largest audiobook and preserve the content length. Uploading the exact bytes of a scanned single-file edition to the same library moves that catalog entry to managed storage. The original file remains untouched.

For a multi-disc or multi-track book, select **Upload audio tracks as one audiobook**. Choose 2–500 tracks or a folder, remove unsupported files, enter the title and review the numbered order. The combined limit is 8 GiB. Move a track with the arrows or type its position. Enve keeps the original tracks and creates one catalog entry after the last track has been checked. Leave the option off to upload separate books.

[Review audiobook tracks](screenshots/BrowserAudiobook.png) · [Phone layout](screenshots/BrowserAudiobookPhone.png)

If the connection drops, retry or reopen **Upload books → Unfinished audiobooks** within 24 hours of starting. Choose the original files again. Enve matches names, sizes and modification times to restore the order. Check the order carefully if discs have identically named files. Only reuse saved tracks if the contents are unchanged. Otherwise choose **Discard partial upload** and start again. Each account can have up to eight unfinished books. Restoring a backup clears these unfinished uploads.

Administrators can create libraries and accounts, assign library access and permissions, reset local passwords and remove regular accounts. Password changes and resets sign out the affected account’s Enve sessions. A standalone administrator reset also removes its single sign-on connection.

With the optional Grimmory integration, uploads use the destination server's naming patterns, folder settings and multipart limit. Run a scan after uploading to an unwatched folder.

[Upload books on a phone](screenshots/UploadPhone.png)

### Copy managed books to an organized folder

Standalone administrators can make readable copies of uploads and imports while keeping the managed originals, library permissions and reading positions in place. Anyone with filesystem access to a copy can read it independently of Enve. Choose a dedicated, private folder. Copies are separate from Enve backups and do not track later changes.

Create a writable directory on a filesystem that supports hard links within that directory. Keep it separate from Enve data, backups, scanned folders, media roots, BookDrop and completed downloads. For Docker, add a bind mount such as `/srv/books/organized:/organized` to the library service and set `ENVE_FILING_DIR=/organized` in the Compose environment. For a direct installation, set the variable to the absolute host path. Restart the server. Leaving the variable unset disables filing. If a reverse proxy fronts the server, allow up to 30 minutes for a large batch.

1. Open **File storage** on a book or select up to 20 books in **Discover → Table** and choose **File storage**. Leave **Operation** set to **Copy to folder**. A batch can contain up to 500 files.
2. Review the filenames, required space and available space. Use **Author – Title [book ID]** to separate books with the same title. Audiobooks keep their original formats and numbered track order.
3. Confirm the destination’s access and choose **Copy**. Enve skips scanned books, matching copies and conflicts. Each new file passes a SHA-256 check before it appears under its final name. Existing files are never overwritten.
4. After an interruption, preview again. Enve recognizes matching files and copies only the missing ones. A failed batch may have completed some files already. Recovery cleans up a recorded partial file only when the folder and file identities still match. After a remount that changes device IDs, inspect hidden `.enve-*.part` files manually.

[Review two editions](screenshots/Filing.png) · [Copy a book on a phone](screenshots/FilingPhone.png)

### Choose which files Enve serves

After copying, open **File storage** and choose **Use organized copies**. Pick the same filename pattern you used to make the copies. Enve compares each copy and its managed original against the catalog’s SHA-256 fingerprint. Review the current source and the filenames before confirming. An audiobook needs every track to pass. Only books marked **Ready to switch** change. Scanned books stay in their source folders.

The choice survives a restart. Enve uses the verified files for downloads, reading and streaming. Links, permissions, book IDs, positions and track order stay the same. If an organized file changes or disappears, the next request uses its managed original. Other tracks can still play from the organized folder. After a remount or file replacement, preview again to verify the copies.

To undo, choose **Use managed originals** and confirm. This works with the filing folder offline while `ENVE_FILING_DIR` is configured. Removing the setting disables organized delivery. Re-enabling it can reactivate previously selected copies if their identities still match.

Both sets of files remain on disk. Keep managed storage online for fallback, metadata edits and backups. Changing a title does not rename an existing copy. An edit to the file itself can require a new copy. Restored backups start with managed originals.

[Review a switch](screenshots/StorageSource.png) · [Phone preview](screenshots/StorageSourcePhone.png) · [Return to originals](screenshots/StorageFallbackPhone.png)

### Move cataloged books

Open a book and choose **Move files**. To move several books together, open **Discover → Table**, select up to 20 books and choose **Move files**. Choose the destination library and review the list. Administrators and accounts with library management permission can move books between libraries assigned to them.

**Standalone storage** keeps uploaded books and BookDrop imports in a shared, content-addressed store. Enve checks the SHA-256 digest of each ready file and changes library membership in a single transaction. The book and file IDs, metadata, collections and private progress stay with each edition. Readers need access to the destination library to continue reading or listening.

Enve skips scanned read-only files, books already in the destination, and conflicts involving duplicate filenames or content. If access, the source file or a reviewed edition changes during verification, the batch stops. Review again before retrying. A failed checksum requires restoring the affected file.

[Review a standalone move](screenshots/NativeMove.png) · [Phone layout](screenshots/NativeMovePhone.png)

**Grimmory integration** also lets you choose a configured folder on local storage. Enve gives each book its own destination folder and keeps its formats, attachments, names, and catalog IDs together. The copy is checked before the catalog changes and the original is removed. Reading positions, listening positions, bookmarks and highlights keep their existing file IDs. Enve skips collisions, incompatible formats, overlapping roots and shared source paths. If something changes after review, inspect the updated preview before confirming again.

If the result says **Moved · old folder needs a look**, the catalog points to the verified destination and an old source needs review. Check the source before removing anything. The destination library’s access rules apply after the move. If an outside process changes the affected libraries during a move, rescan them after the move finishes.

[Review a batch move on desktop](screenshots/RelocateBooks.png) · [Review a book move on a phone](screenshots/RelocateBooksPhone.png)

### Provider ratings

Open **Match metadata** to compare the public scores returned with an edition. Google Books, Apple Books, Audible and Open Library can supply a score out of five. Each score shows the source ID and, when available, a rating count or an Audible review count. Open Library scores refer to a work and can span editions.

Select a score during review to save it for everyone with access to the book. Rating boxes start unchecked. **My rating** stays private. Use **Edit catalog metadata** to remove or protect individual provider scores.

In **Administration → Metadata**, choose a library and enable **Include public ratings** to save scores during refreshes. This starts off and uses only providers already selected for the lookup. Field protection, fill or replace mode and review settings apply. A missing score leaves a saved one alone. Transfers from Enve can include existing provider scores. Grimmory transfers can carry Apple Books scores and Audible scores on recordings with matching source identifiers.

### Match an ebook or audiobook

Open an EPUB, PDF or audiobook and choose **Match metadata**. Enve searches an enabled provider as soon as you open the dialog. It can send the title and author, an Audible ASIN, an ISBN, a Google Books volume ID or an Apple Books ID. Change the search terms or provider to find a different edition. If the first title search returns nothing, Enve can try a shorter title without the author. Opening a book alone never starts this search.

For a known edition, select **Volume ID** under Google Books or **Apple Books ID** under Apple Books. Keep the capitalization and punctuation in Google IDs. Enve reuses saved store IDs on refresh. If Apple Books returns a different ID or a different format, Enve leaves that lookup unmatched. Choose **Title & author** to search more broadly.

Compare the covers, dates, narrators and running times. A 100% text match can still describe several editions. When both recordings have a runtime, the score gives length 70% of the weight, title 20% and author 10%. Check the edition identifier and any warnings before saving.

![Audible editions of Alice in Wonderland showing a runtime discrepancy](screenshots/MatchAudiobook.png)

Choose **Review** to compare the library and provider values. Check the fields to save, edit a suggestion or click **Use current** to keep a value. **Fill missing** preserves populated fields. A warning starts the review with every field unchecked. Locked fields stay protected. Your browser remembers the source and fields you deselected after saving, separately for each account, library and format group.

[Compare Dracula editions](screenshots/MatchEbook.png) · [Review fields](screenshots/MatchReview.png) · [Compare covers on a phone](screenshots/MatchCoversPhone.png)

### Quick Match

Administrators can open **Discover → Table**, select up to 50 books from one library and choose **Quick Match**. Pick one provider that supports every selected format. Existing details and covers are preserved by default. The two replacement options are independent and follow the library settings. Open Library supports individual lookups only.

The server keeps working after you close the browser. Follow progress in **Administration → Metadata**. Uncertain matches, ties and custom cover replacements wait for review. The library can also require review for every match. A book that changes while queued needs a new lookup.

### Metadata settings and refreshes

Enve stores metadata, provider preferences, library policies and refresh jobs locally. All built-in providers start turned off. A lookup can send a title, author, ISBN or edition ID to an enabled provider. You can run a library with embedded metadata alone.

| Provider | What it looks up | When it runs |
| --- | --- | --- |
| Audible | Audiobooks by ASIN or title and author in the selected store | Individual books, library refreshes and new arrivals |
| [Google Books](https://developers.google.com/books/docs/v1/using) | EPUBs and PDFs by volume ID, ISBN or title and author | Individual books, library refreshes and new arrivals with a server key |
| [Apple Books](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/Searching.html) | Ebooks and audiobooks by [store ID](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/LookupExamples.html) or title and author | Individual books, library refreshes and new arrivals |
| [Open Library](https://openlibrary.org/dev/docs/api/search) | Books by ISBN or title and author | Individual books under its [usage guidance](https://openlibrary.org/developers/api) |

1. Open **Administration → Metadata** and enable a provider. For Audible, choose the store where you bought your audiobooks. For Google Books, [configure the key file](#configure-google-books) first. To use your own service, enable a search plugin in **Plugins**.
2. Set up to four providers per field and save your priority order. Select a library to override the defaults, disable individual fields, merge genres or replace existing values. **Use server defaults** removes the override.
3. Choose **Refresh selected library** or open one book and choose **Refresh book metadata**. To match new uploads and newly indexed files, turn on **Match newly scanned or uploaded books** for the library. Ordinary rescans of unchanged books skip automatic matching.
4. Open a refresh job to compare proposals with the catalog. Uncheck fields you want to keep, then choose **Apply selected fields** or **Dismiss match**. Review is on by default. If you disable it, ambiguous matches, title-only matches, conflicting credits on an ISBN match and partial provider failures still need review. Interrupted jobs resume after restart. Cancelling a job stops further lookups and leaves completed edits intact.

For audiobooks, Enve reads ASIN tags from the media and compares the provider’s narrator credits and runtime with the local recording. A runtime difference larger than two minutes or 2% of the local duration, whichever is greater, triggers review. When multiple editions score equally, Enve flags the proposed edition for inspection. Expand **Read full description** for long text. Confirm the correct recording before applying narrator or series details.

[Audible provider settings](screenshots/AudibleProvider.png) · [Review an Audible recording](screenshots/AudibleReview.png) · [Google Books review on a phone](screenshots/GoogleBooksReviewPhone.png)

Under **Edit catalog metadata → Protect metadata fields**, select any fields you want to keep through automated refreshes, shared metadata imports and bulk edits. You can still change them directly in that editor. These operations update the catalog and leave the original files untouched. A stale proposal will be refused if the book or policy changes. Dismiss it and refresh again.

[Review on desktop](screenshots/NativeMetadata.png) · [Review on a phone](screenshots/NativeMetadataPhone.png) · [Protected fields](screenshots/NativeFieldLocks.png)

### Refresh covers by library

Cover refresh starts off. In **Administration → Metadata**, enable the providers you want to use. Under **Apply to**, select a library, then choose **Cover refresh**. You can fill gaps or allow Enve to replace existing artwork. Check the sources you want, move your preferred source to the top and choose **Save library settings**. Cover priority is independent of text field priority.

Apple Books can supply book and audiobook covers. Audible supplies audiobook artwork and Google Books supports EPUB and PDF. Enve skips disabled providers. Open Library is available only on individual books when editors can search for covers in that library. A refresh uses the matched edition and downloads the image on the server. If FFmpeg becomes unavailable, Enve pauses new image lookups. You can still refresh text and review previously downloaded artwork.

**Review matches before applying** governs manual refreshes and new arrivals. Scheduled batches, uncertain matches and replacements of custom covers always wait for review. Locked covers are skipped. In a refresh job, compare the current and proposed images, select the fields to keep and choose **Apply selected fields**. A custom cover replacement starts unchecked. If you replace one, Enve keeps the underlying folder or embedded image but cannot recover your earlier custom upload.

[Provider order](screenshots/CoverPolicy.png) · [Phone settings](screenshots/CoverPolicyPhone.png) · [Review covers](screenshots/CoverComparison.png) · [Phone comparison](screenshots/CoverComparisonPhone.png)

Enve holds up to 256 MiB of pending JPEGs across all administrators. Apply or dismiss pending matches to free space, then start a new refresh. Failed image lookups appear in the job’s retry list. The cover goes into Enve’s catalog. Writing [selected text fields to an EPUB or CBZ](#write-catalog-metadata-to-an-epub-or-cbz) is a separate action.

The optional Grimmory integration uses its own provider settings and refresh jobs.

### Schedule a library refresh

In **Administration → Metadata**, choose a library under **Apply to**. Enable **Run daily**, choose a UTC time and set **Titles per run** to a number from 1 to 500. The form shows the local time and the next run. Choose **Save schedule**. **Run batch now** starts the next batch and keeps the daily time.

Each batch continues from the last processed title and starts over at the end of the library. Enve skips titles with pending reviews or unresolved lookups under your current policy. **Scheduled matches always wait for review.** To pause future batches, clear **Run daily** and save. Cancel an active batch from **Metadata refresh jobs**.

Only the administrator who saved the schedule can run it on demand and review its jobs. Another administrator can take over future runs by saving the schedule. If the library is busy at the scheduled time, Enve skips that run. After downtime, Enve runs at most one overdue batch per library. Check the saved time and enable the schedule again after changing providers or library metadata settings.

[Schedule on desktop](screenshots/MetadataSchedule.png) · [Schedule at phone width](screenshots/MetadataSchedulePhone.png)

#### Recover failed lookups

Open a finished or cancelled job and look for **Unfinished lookups**. Enve shows the first ten affected titles and names the providers that failed. Choose **Retry** beside one title or retry the entire list. If a provider requests a delay, the controls show when you can try again.

The new job contacts only the failed sources and reuses the other answers, including searches that found nothing. It skips changed books and holds every new match for review. You can also apply or dismiss a partial match in the original job to remove that title from the retry list. Cancelling a retry leaves the unprocessed titles in the original job. If provider or library settings have changed, start a fresh refresh.

[Retry failed lookups](screenshots/MetadataRecovery.png) · [Retry at phone width](screenshots/MetadataRecoveryPhone.png)

#### Configure Google Books

Enable the Books API for your Google Cloud project and [create a restricted API key](https://cloud.google.com/docs/authentication/api-keys-use). Put only the key in a file outside the repository and media folders. For Docker Compose, add the following to `compose.override.yaml`, adjusting the host path. The container's node user needs read access.

```yaml
services:
  library:
    environment:
      ENVE_GOOGLE_BOOKS_KEY_FILE: /run/secrets/google-books
    volumes:
      - /srv/enve/secrets/google-books:/run/secrets/google-books:ro
```

Recreate the service with `docker compose up -d`. For a direct Node installation, set `ENVE_GOOGLE_BOOKS_KEY_FILE` to the local file path and restart Enve. In **Administration → Metadata**, select **Google Books**, check **Enabled** and save. A library with its own priorities may need the new provider added to specific fields. Older library overrides keep their existing choices.

The browser sees only the configuration status. Enve sends the key in the Google request header. If you remove the file, also unset the path before restarting. Without a configured key, Enve skips Google Books even if the saved preference is on.

### Write tags and artwork to audiobooks

After [matching an edition](#match-an-ebook-or-audiobook) or editing its catalog details, an administrator can write the approved information into managed audio files. This is a separate action. You can keep the catalog and original files different.

1. Open the audiobook and choose **Write metadata to file**. Compare the embedded values with the catalog. To replace the artwork, first save the new image in **Manage cover** or during matching.
2. Select the fields to include. For a multi-track book, **Album title** changes the book name while each track keeps its own title. Check the number of affected tracks and the sample shown when values differ.
3. To include saved chapter edits, select **Chapters**. It starts unchecked. Compare the names and start times, or select **Only differences**. For a book split across files, choose a track to inspect. Every file starts at zero. When a chapter continues across a file boundary, the next file opens with the same chapter name.
4. Choose **Write fields** and confirm with **Write tags**. Keep the dialog open to see the result. If someone changed the edition, review the refreshed values before confirming again.
5. To undo all file edits, choose **Restore original**. Enve restores every track from before the first write. The catalog, bookmarks, chapter edits and listening positions stay as they are.

[Compare artwork and tags](screenshots/AudioTags.png) · [Review multiple tracks on a phone](screenshots/AudioTagsPhone.png)

[Compare chapter names and times](screenshots/WriteChapters.png) · [Inspect the next track on a phone](screenshots/WriteChaptersPhone.png)

Enve writes MP3, M4A, M4B, FLAC, WAV, Ogg and Opus files in managed storage. Raw AAC and files in scanned folders stay read-only. Fields with no catalog value are left alone. Tags include title, artist, album artist, narrator as composer, publication details, series, description, genres, tags, ISBN-13 and ASIN. Player support for custom fields varies.

Enve checks the tags, chapter names, millisecond start times, audio stream and duration before switching the whole set together. The recording stays in its original encoding. Files with multiple audio streams or unsupported tracks can’t receive chapter edits. FLAC, Ogg and Opus accept up to 999 markers per file. You can also export a single M4B with the saved list.

The resulting audiobook must fit the 8 GiB upload limit. Reserve space for a working copy and the retained originals. New downloads use the updated files. Server backups include both versions.

### Write catalog metadata to an EPUB or CBZ

Administrators can update a managed file after editing the catalog. Open an uploaded or imported edition, choose **Write metadata to file**, compare the values and select the fields to include. Confirm with **Write to file**. If someone changes the catalog during review, check the refreshed values and select any changed fields again.

[Desktop review](screenshots/EmbeddedMetadata.png) · [Phone layout](screenshots/EmbeddedMetadataPhone.png)

To embed a new cover, first save it in **Manage cover** or during [matching](#match-an-ebook-or-audiobook). Open **Write metadata to file** and compare the images. **Cover art** starts unchecked and stays separate from **Select all text fields**.

- In an **EPUB**, replacing a cover changes every use of that image. If an EPUB 2 or 3 has no declared cover, Enve can add one to the package without inserting a reading page.
- In a **CBZ**, the cover is a reading page. Enve shows the page marked as the front cover, or page 1 if no front cover is marked. Check the preview carefully. Selecting **Cover art** replaces that page. Leave it unchecked to keep the comic intact and use the catalog cover only.

[Compare EPUB artwork](screenshots/WriteCover.png) · [Review the exact comic page on a phone](screenshots/WriteCoverPhone.png)

Existing images keep their archive path and format. JPEG and PNG are supported. WebP needs an FFmpeg build with the WebP encoder. Enve skips animated images, GIF, SVG, ambiguous covers and marked double-page spreads. If the cover can’t be written, the dialog explains why.

**Other fields you can write**

- **EPUB** supports the main title, authors, publisher, language, description and subjects.
- **CBZ** supports those fields in `ComicInfo.xml`, plus tags, series, issue number and count, publication date and comic credits. Enve can create the metadata document if it is missing.
- **CBR, CB7 and scanned folders** keep their source files intact. Use [sidecars](#save-and-restore-metadata-sidecars) for a separate metadata file.

New downloads and email attachments use the updated edition. Existing downloads, other library copies, reading positions and bookmarks stay unchanged. **Restore original** brings back the exact file from before the first write and keeps the current catalog details. Server snapshots include both files. Reserve space for the original, the new archive and temporary copies. Enve removes unused generated copies at startup.

Each file must be at most 250 MiB and expand to at most 1 GiB. Enve checks each archive entry and reads the result back before switching files. Signed or encrypted packages, damaged archives and fields that cannot be represented safely are refused.

### Save and restore metadata sidecars

A sidecar is a separate file containing one edition’s catalog details. Enve keeps it in `sidecars/<book ID>/book.metadata.json` under the server’s data directory. It works with uploaded books and read-only library folders. The JSON includes a filename and content fingerprint. Private reading history, notes and account credentials stay out of the file.

1. Open **Administration → Metadata → Write metadata to disk**. Turn on **Save sidecar files**. All options start off.
2. Choose when to write files. You can save after edits, after scans and uploads, or only on request. Turn on **Include a JPEG cover** to save available artwork separately. Choose **Save writeback settings**.
3. Choose **Write all sidecars** to include the existing catalog. Enve resumes queued work after a restart. The saved count includes books with an earlier successful write even if a later update failed.
4. If a file was edited outside Enve, move your copy somewhere safe before choosing **Retry failed**. This retries only failed editions. Turning off sidecars leaves existing files in place.

To recover metadata, first make a separate copy of the saved JSON. Open **Discover → Table → Import catalog metadata**, select the destination library and choose the file. Enve matches the indexed file fingerprint within that library, even after a rename. A version 1.0 Grimmory sidecar uses catalog matching instead. Check the proposed edition carefully.

Select the edition and the fields to restore. **Fill empty fields** preserves populated values. To restore an earlier title, select **Title**, choose **Replace with export values**, preview and confirm. Locked fields stay protected. Use [Review undo](#undo-a-metadata-import) to restore eligible catalog fields. Automatic writes can replace the server’s saved JSON after an edit. Upload saved artwork separately through **Manage cover**. Enve ignores file paths in imported JSON.

Keep a separate backup of your database and media. Sidecars capture the most recent saved metadata and cannot recover a missing book or reading history.

[Desktop settings](screenshots/NativeSidecars.png) · [Phone settings](screenshots/NativeSidecarsPhone.png) · [Restore preview](screenshots/NativeRestorePhone.png)

### Provider plugins and book requests

Run a provider as a separate service, allow its origin in `ENVE_PLUGIN_ORIGINS`, then add the base URL in **Administration → Plugins**. Set `ENVE_PLUGIN_SECRET` to store an optional write-only Authorization header for that provider. Use **Test connection** to check its manifest.

From a book page, open **Edit catalog metadata → Search metadata plugins**. Select a provider, compare the result and choose the fields you want to bring into the editor. The catalog changes when you save the editor. For providers that also accept book requests, enable **Allow book requests** after registration. Administrators and readers with BookDrop permission can search for a title in **Book requests** and confirm a submission. Turn on **Require admin approval** to hold those submissions in **Administration → Book requests** until an administrator approves or declines them. The private request history shows each decision and any response reference from the provider.

A provider serves JSON under its registered base URL. `GET provider/info` returns a stable `key`, `name`, `version` and a `capabilities` array. Use `search` for metadata matches, `book` for full metadata lookup, and `request` for accepting book requests. `GET search` accepts `query`, `author`, `isbn` and `limit`, and returns `{ matches: [...] }` with at least an opaque `id` and `title` for each record. Request searches add `purpose=request`. `GET book/{id}` returns the full record. `POST request` receives a result ID, bibliographic fields and an `Idempotency-Key` header. It returns `{ status, reference }` with status `accepted`, `duplicate` or `rejected`. The provider handles fulfillment. Enve records submissions locally and keeps uncertain outcomes in the request history.

[Review metadata on a phone](screenshots/MetadataPluginPhone.png) · [Book requests on a phone](screenshots/BookRequestsPhone.png)

### Download directly from an OPDS 2 catalog

Add an `opds2` entry to the `indexers` array in the file referenced by `ENVE_ACQUISITION_CONFIG`. The catalog’s search URL can end in `{?query}` or contain `{searchTerms}` in an existing query parameter. In **Book requests**, select the catalog and choose an edition. Once approved, Enve resolves the edition again and downloads the file itself. If you only use OPDS catalogs, omit `downloaders`. Keep the usual import account and destinations. [OPDS 2 catalog specification](https://specs.opds.io/opds-2.0)

```json
{
  "id": "open-catalog", "name": "Open catalog", "type": "opds2",
  "url": "https://catalog.example/opds/search{?query}",
  "mediaOrigins": ["https://files.example"]
}
```

Enve accepts direct acquisition links for supported ebook and audiobook formats. Standalone OPDS searches include MP3, M4A, M4B, Opus, FLAC, Ogg, AAC and WAV. Enve checks the installed readers before offering comic formats. The catalog origin is allowed for downloads. Add exact media origins such as `https://files.example` for separate hosts. An optional `authorization` value sends an HTTP Authorization header only to the catalog origin. Use direct links because redirects are declined. Catalogs that rotate a download URL should provide a stable publication identifier so Enve can resolve the same edition after approval.

Enve stages one direct transfer at a time while torrent and Usenet requests continue. Each transfer is bounded by `directMaxBytes`, which defaults to 1,073,676,288 bytes. The destination library’s upload limit also applies. Enve verifies the staged file, removes it after upload and links the request to the indexed book.

[Choose an EPUB or PDF on desktop](screenshots/DirectOPDSEditions.png) · [Open an imported audiobook on a phone](screenshots/DirectOPDSPhone.png)

### Download requests directly into the library

Enve can search a Torznab indexer and send a selection to qBittorrent, Transmission or Deluge, or search a Newznab indexer and send it to SABnzbd or NZBGet. Use the per-indexer Torznab or Newznab endpoint when running Prowlarr. Enve follows the download in the background and adds the finished file to the destination library. The request history links to the book when Enve confirms it in the catalog. Use indexers and releases you have permission to access. [Torznab and Newznab API](https://torznab.github.io/spec-1.3-draft/external/newznab/api.html) · [qBittorrent WebUI API](https://github.com/qbittorrent/qBittorrent/wiki/WebUI-API-%28qBittorrent-5.0%29) · [Transmission RPC](https://github.com/transmission/transmission/blob/main/docs/rpc-spec.md) · [Deluge Web API](https://deluge.readthedocs.io/en/latest/reference/webapi.html) · [SABnzbd API](https://sabnzbd.org/wiki/advanced/api) · [NZBGet API](https://nzbget.com/documentation/api/)

Set `ENVE_ACQUISITION_CONFIG` to an absolute file path readable by the Enve process. Keep the file and its credentials out of Git and restrict access to the Enve operator and process. Give a dedicated Enve import account **Upload** and **Download** access to the chosen libraries. Standalone uploads are indexed immediately. In integration mode, use an account on the connected catalog with **Manage libraries** permission to trigger a scan. Use `GET /api/v1/enve/admin/libraries` while signed in as an administrator to find each destination’s library ID and folder ID.

```json
{
  "importAccount": { "username": "enve-import", "password": "your-import-account-password" },
  "requireApproval": true,
  "destinations": {
    "ebook": { "libraryId": 1, "pathId": 1 },
    "audiobook": { "libraryId": 2, "pathId": 2 }
  },
  "indexers": [
    {
      "id": "book-torrents", "name": "Book torrents", "type": "torznab",
      "url": "http://prowlarr:9696/1/api", "apiKey": "your-torznab-key",
      "downloader": "qbittorrent"
    },
    {
      "id": "book-usenet", "name": "Book Usenet", "type": "newznab",
      "url": "http://prowlarr:9696/2/api", "apiKey": "your-newznab-key",
      "downloader": "sabnzbd"
    }
  ],
  "downloaders": [
    {
      "id": "qbittorrent", "name": "qBittorrent", "type": "qbittorrent",
      "url": "http://qbittorrent:8080", "username": "enve", "password": "your-webui-password",
      "category": "enve-books", "pathPrefix": "/complete/enve-books", "localRoot": "/downloads/qbittorrent"
    },
    {
      "id": "sabnzbd", "name": "SABnzbd", "type": "sabnzbd",
      "url": "http://sabnzbd:8080", "apiKey": "your-sabnzbd-key",
      "category": "enve-books", "pathPrefix": "/complete/enve-books", "localRoot": "/downloads/sabnzbd"
    }
  ]
}
```

Set the downloader categories to dedicated completed folders. For qBittorrent, configure the category save path and automatic torrent management so it uses that path. Match `pathPrefix` to the path the downloader reports and `localRoot` to the same folder as seen by Enve. In Compose, mount the completed folders and the JSON file read-only in the Enve container. For example, map the qBittorrent host folder to `/downloads/qbittorrent:ro` and point `ENVE_ACQUISITION_CONFIG` at the configuration’s container path. Keep the download clients and Enve on a shared private network. An indexer can override its defaults with `"categories": { "ebook": [7020], "audiobook": [3030] }`.

For Transmission 4.0 or later, set the Torznab indexer’s `downloader` to the Transmission entry’s ID. Use the service’s base URL or its full RPC endpoint, including any proxy prefix. Enter the Transmission RPC username and password if authentication is enabled. The optional category becomes a Transmission label. Enve downloads each request into its own folder under `pathPrefix` and waits for the selected files to be complete. An existing torrent keeps its labels and files if another request encounters it.

```json
{
  "id": "transmission", "name": "Transmission", "type": "transmission",
  "url": "http://transmission:9091", "username": "enve", "password": "your-rpc-password",
  "category": "enve-books", "pathPrefix": "/downloads/books", "localRoot": "/downloads/transmission"
}
```

For Deluge 2.x, set the Torznab indexer’s `downloader` to the Deluge entry’s ID. Connect the Deluge Web UI to the intended daemon before Enve submits a request. Set the service base URL or full `/json` endpoint and the Web UI password. The optional category names a subfolder inside `pathPrefix`. Deluge downloads each Enve request into its own folder inside that location. Keep those folders in place until Enve completes the import.

```json
{
  "id": "deluge", "name": "Deluge", "type": "deluge",
  "url": "http://deluge:8112", "password": "your-deluge-web-password",
  "category": "enve-books", "pathPrefix": "/downloads/books", "localRoot": "/downloads/deluge"
}
```

For NZBGet, set the Newznab indexer’s `downloader` to the NZBGet entry’s ID. Configure a category that creates a separate output directory for each download, and keep completed jobs in history until Enve imports them. Use the service base URL and an NZBGet restricted username and password. Enve appends `jsonrpc` to the URL and sends the credentials in the HTTP Authorization header. Use HTTPS if the connection crosses an untrusted network. [NZBGet authentication and permissions](https://nzbget.com/documentation/api/#authentication)

```json
{
  "id": "nzbget", "name": "NZBGet", "type": "nzbget",
  "url": "http://nzbget:6789", "username": "enve", "password": "your-restricted-password",
  "category": "enve-books", "pathPrefix": "/downloads/enve-books", "localRoot": "/downloads/nzbget"
}
```

#### Choose a library for each request

For example, to let readers send a CBR to **Comics** or an EPUB to **Books**, list both libraries under `ebook`. Keep the single object for any format with just one destination. Each format accepts up to 32 distinct library and folder pairs.

```json
{
  "destinations": {
    "ebook": [
      { "libraryId": 1, "pathId": 1 },
      { "libraryId": 3, "pathId": 3 }
    ],
    "audiobook": { "libraryId": 2, "pathId": 2 }
  }
}
```

Restart Enve after changing the configuration file. Open **Administration → Book requests → Request destinations** to pause new requests or choose a default for each format. These settings take effect when you save. Readers see only enabled destinations in their assigned libraries. If the default is unavailable, Enve selects the first eligible entry in configuration order.

In **Book requests**, choose the library before searching. Changing libraries clears the results. Requests already submitted keep their destination through approval, replacement and import, even if you pause that destination. Leave the folder in the configuration until those requests finish. Removing it stops automatic import there.

[Choose a library](screenshots/RequestDestinationChoice1260.png) · [Request a comic on a phone](screenshots/RequestDestinationChoice390.png) · [Manage defaults](screenshots/RequestDestinationSettings1260.png) · [Manage defaults on a phone](screenshots/RequestDestinationSettings390.png)

#### Review and import requests

Readers with BookDrop permission can request from libraries assigned to their accounts. An administrator reviews those requests under **Administration → Book requests** with the default approval setting. Once approved, closing the browser leaves the worker running. Enve imports single-file editions directly. When an audiobook arrives as consecutively numbered tracks, numbered disc folders or unnumbered files with a consistent album and track order in their tags, Enve uses FFmpeg to make one chaptered M4B. Ambiguous track order, multi-file ebook releases and archive-only downloads go to **Needs attention**. **Recheck request** can resume tracking a known download or verify a file in the library after an indexing failure. Library upload limits and naming patterns apply. Completed download files stay in their original folders.

Before approving a pending request, choose **Find a different release** to search the same indexer or another configured source. Keep the requested book format and edit the title or enter an ISBN. The results show size, publication date and seeder count when the source provides them. **Approve with this release** queues the exact selected result through its configured downloader. Readers who requested the book keep the same history entry and destination.

If a transfer fails before upload or was cancelled, open **Needs attention** or **Transfers** and choose **Replace release**. Search for another edition, then confirm **Start new transfer**. Everyone following the request keeps the same history entry and destination. Enve assigns the new transfer its own temporary folder and downloader tag. If an external downloader has yet to confirm a stop, check its queue before starting another transfer.

Choose **History** beside a request to see the source, edition and time of each stage, newest first. **Recent** shows the last 20 imported or declined requests. **Transfers** includes recent cancellations for 24 hours. For older installations, history starts with the stage recorded at upgrade.

[Choose a replacement](screenshots/ReplacementChoice1260.png) · [Phone layout](screenshots/ReplacementChoice390.png) · [Transfer history](screenshots/ReplacementHistory1260.png) · [History on a phone](screenshots/ReplacementHistory390.png)

For a completed download under **Needs attention**, choose **Choose file** to review eligible books. Pick one complete ebook or audiobook from the download folder or an unencrypted ZIP. Enve files that book in the request's existing destination and updates the request when it appears in the catalog. The original download stays in place. ZIP review accepts up to eight archives per download, with up to 500 entries per archive and 512 MiB per selected book. Other archive types can be unpacked by the download client before import.

#### Combine tracks from a book request

If the download contains multiple books, ambiguous track numbers or a ZIP of recordings, go to **Administration → Book requests → Needs attention → Choose file**. **One file** imports a complete recording in its original format. With FFmpeg and an M4B destination, **Combine tracks** can turn a selection into one audiobook.

1. Select the tracks for one book. You can select a whole folder or disc, mix loose files with ZIP entries and leave out trailers or other books.
2. Choose **Review order**. Edit the title, select a track and use the move buttons or Alt+Up and Alt+Down. For more than five tracks, enter a position and choose **Go to** or **Move here**.
3. Confirm the order and choose **Create audiobook**. Enve saves your selection with the request and builds a chaptered M4B. The reviewed title takes precedence over the album tag. Source files stay in place.

Enve accepts 2–500 tracks of up to 3 GiB each and 6 GiB combined. The ZIP limits above still apply. The assembled file must fit the destination’s upload limit. If a selected file changes before preparation, review the download again.

[Choose tracks](screenshots/TrackRequestSelect1260.png) · [Choose on a phone](screenshots/TrackRequestSelect390.png) · [Review the order](screenshots/TrackRequestOrder1260.png) · [Phone layout](screenshots/TrackRequestOrder390.png) · [Long recordings](screenshots/TrackRequestLarge1260.png) · [Jump to a track on a phone](screenshots/TrackRequestLarge390.png)

#### Recover or cancel a request

An interrupted upload goes through a catalog check when Enve resumes. Enve scans the original destination and links the request when the indexed book matches the file it sent. Under **Needs attention**, **Recheck request** can resume the catalog check. **Retry import** checks the destination again and tries a single upload if no match is found. Keep the original download available so Enve can recover it if its staged copy is gone.

The original requester can choose **Cancel request** in request history. Administrators can cancel from **Administration → Book requests → Transfers** or **Needs attention**. Cancelling stops library import for everyone following the request. Enve pauses the matching job in qBittorrent, Transmission, Deluge, SABnzbd or NZBGet and keeps the files those clients already saved. It clears its own staging for direct downloads. The request reports whether the downloader confirmed the pause. Once Enve starts uploading to the library, the operation can finish and the cancellation control disappears.

[Deluge on desktop](screenshots/Deluge.png) · [Deluge on a phone](screenshots/DelugePhone.png) · [Transmission on desktop](screenshots/Transmission.png) · [Transmission on a phone](screenshots/TransmissionPhone.png) · [NZBGet on desktop](screenshots/NZBGet.png) · [NZBGet on a phone](screenshots/NZBGetPhone.png)

[Request approval](screenshots/LibraryRequestApproval.png) · [Completed requests on a phone](screenshots/LibraryRequestsPhone.png)

### Book delivery

Audiobookshelf clients share your **Saved recipients**. Sign in or refresh authorization to load `ereaderDevices`. Each device has a name, an email address, `availabilityOption` set to `specificUsers` and a `users` array containing only your account ID as a string. Only readers with delivery and download access see the list.

**Saving the device list replaces all your saved recipients**, including entries created in Enve. Send the entire `ereaderDevices` array with up to 100 unique names and addresses. An empty array clears your list. Renaming a device keeps its default status. If the default address is removed, the first remaining entry becomes the default.

To email the original EPUB, PDF, CBZ or CBR, send the string `libraryItemId` and exact `deviceName` to `POST /api/emails/send-ebook-to-device`. Enve uses the default available mail provider. If two saved recipients share a name, rename one before sending. Both interfaces share the same size and delivery limits.

Enve Library can email an original EPUB, PDF, CBZ, CBR or CB7 file directly through an SMTP server. The receiving device or service must accept that format. Each reader has a private address book.

1. As an administrator, open **Book delivery → Mail providers**. Enter a name, SMTP host, port and sender address. Port 465 uses TLS immediately. For port 587, keep **Require STARTTLS** selected. Sign-in requires TLS. Only use unauthenticated, unencrypted delivery for a trusted local relay.
2. To let readers use this provider, enable sharing and grant them **Email book files** and **Download books**. Readers see the provider name. Only its owner can change its settings or delete it.
3. Under **Saved recipients**, add the destination address. Choose a preferred recipient if you have several. Some e-readers require you to approve the sender address first.
4. Open a title and choose **Email a file**. Check the file, mail provider and full address, tick the confirmation box, then choose **Send email**. A successful response means the relay accepted the message. Check the recipient’s inbox for final delivery.

[Desktop confirmation](screenshots/BookDelivery.png) · [Phone confirmation](screenshots/BookDeliveryPhone.png)

The limit is 18 MiB per attachment and ten attempts per account per hour. After a successful or uncertain submission, wait ten minutes before sending that file to the same recipient again. If the connection drops, check the inbox before retrying. Enve never retries automatically.

Standalone mode encrypts SMTP passwords using a key in `DATA_DIR/.smtp-key`. Protect the entire data volume. Changing the host, port, username or connection security requires entering the password again. Disabling authentication clears it. Standalone snapshots keep recipients and omit SMTP providers. Reconfigure providers after restoring. Optional Grimmory mode continues to use its own provider settings and delivery queue.

## What works

- **Hearth** displays recent reading and listening positions separately, active club reads and recent arrivals.
- **Library** searches titles, authors and tags. Combine tags and a file format, then save the filters as a private smart shelf. Use **Collections** to create and manage personal book lists. Administrators can share collections with readers who have access to the books. Catalog paging accepts up to 200 entries per request. Downloads require the account’s download permission.
- **Reading status and ratings** are private to the account and independent of the saved reading position.
- **Reading** stores Readium locators for EPUBs and page numbers for fixed-page formats. Open reflowable or fixed-layout EPUBs in the browser or in Enve Book Player. The browser keeps reading positions in sync across sessions.
- **Audio** streams one or more tracks, supports byte ranges and reports conflicts between devices. Open audiobook options for chapters, replay, playback speed, sleep timer and bookmarks. If the browser cannot decode a track, the player shows **Preparing compatible audio** while the server creates a seekable MP3. For tracks longer than two minutes, playback can start with the section around your saved position while the rest converts. You can still jump to a chapter, change speed or save a bookmark. A slow source or a failed section can delay playback until the full track is ready. Choose **Export as one M4B** on the book page to combine tracks and chapters into one download. Exports require download permission. Conversion and export use the container's FFmpeg, or `ffmpeg` and `ffprobe` on PATH for a direct Node launch.
- **[Clubs](#read-together-in-a-book-club)** use the library session for invitations, voting, book selection, meetings, attendance, checkpoint discussions, moderation, archives and host transfer.
- **Up next and Notebook** keep a private ordered queue and personal notes for each account. From a book's details, open **Journal entries** to add, edit, move to trash, restore or import entries. Select the title from an Enve Book Club journal export or notebook Markdown file and check each batch before importing it into that book. Reimporting leaves existing and trashed entries in place.
- **Reading goals and activity** show an annual book target and recent reading and listening time on Hearth. Choose [Explore activity](#explore-reading-and-listening-activity) for a daily calendar and genre comparisons. Targets are personal to the account. A concurrent edit must be reviewed before it replaces the saved goal.
- **Catalog tools** let authorized users scan configured folders, upload files and manage metadata and artwork. Configure a separate folder for BookDrop review and use **Scheduled scans** to automate library and inbox checks.
- **Live updates** refresh Hearth, Up next and Listen when the same account changes reading or listening progress, queues or goals in another session. Open readers and audio playback continue at their current positions.
- **Interrupted sync** keeps up to 32 recent position and activity saves for seven days in the same browser profile. Enve retries them when you reconnect or reopen the service. A newer server position takes precedence. Signing out clears the current account’s pending saves.

The browser uses Readium for EPUB and PDF.js for PDFs. A standalone installation manages its own accounts, library permissions, media, metadata, collections, reading and listening progress, bookmarks, annotations and clubs. Setting `GRIMMORY_URL` selects a separate installation mode that uses the connected server for its catalog, accounts and media. Check [standalone parity](PARITY.md) for the remaining gaps.

## Player contract

All paths below start at `/api/v1`. Discovery is public. Native login accepts username, password and clientKind set to native. Send the access token using the Bearer authorization scheme. Rotate both tokens together when refreshing. Browser logins use a twelve-hour HttpOnly cookie. Support is determined by the features in the discovery response.

| Area | Routes |
| --- | --- |
| Identity | GET /enve, GET /enve/endpoints, GET /auth/login-options, POST /auth/login, GET /auth/me, POST /auth/refresh, POST /auth/logout |
| Standalone registration | GET /enve indicates `setupRequired` and `reader-invitations-v1`. Browser POST /auth/setup with `code`, `username` and `password` for initial setup or /auth/join with the additional `email` field for an invited reader. Both return a browser session. |
| Reader invitations | Administrators GET /enve/admin/accounts for active invitations, POST /enve/admin/accounts/invitations with `label` and `libraryIds` to receive the code once, and POST an empty object to /enve/admin/accounts/invitations/{invitationId}/revoke to withdraw it. |
| Administrative activity | Discover `server-activity-v1`. Standalone administrators GET /enve/admin/activity with optional `category` (sign-in, accounts, libraries, backups, access, settings), `outcome` (success or failure) and `limit` (1–100, default 25). Pass the returned `nextBefore` as `before` for older entries until it is null. |
| Server health | Discover `server-health-v1`. Standalone administrators GET /enve/admin/health?page=0 for storage, tools, the database version and up to 25 jobs. Check `more` before requesting the next page. The report excludes storage paths, provider URLs, credentials and reader activity. |
| Account removal | Discover `club-account-removal-v1`. Administrators GET /enve/admin/accounts/{accountId}/club-review for `accountRevision`, membership count, hosted clubs and a review `revision`. POST to /enve/admin/accounts/{accountId}/remove with the exact `username`, account `revision` and `clubReview` containing the review `revision` and `decisions`. Each hosted club requires its `id` and one of `userId`, `username` or, only for a sole member, `close: true`. Refresh on HTTP 409. |
| Standalone sign-in | Discover `standalone-oidc-v1` and check GET /auth/login-options for availability. Browser login starts at GET /auth/oidc/start. Signed-in browsers manage links at GET /auth/oidc/connection and POST to its /start, /confirm, /cancel and /remove actions. Use the returned revision and include the current password for start and remove. |
| Native single sign-on | POST /auth/oidc/enve/state. Use the returned endpoint and state with S256 PKCE and a fresh nonce. POST /auth/oidc/callback with `clientKind` set to `native`, `code`, `codeVerifier`, `redirectUri`, `nonce`, `state` and optional `deviceLabel`. Forward `iss` when supplied by the standalone provider. Providers that require this parameter need a client that relays it. Success returns the Enve user and Enve access and refresh tokens. |
| Catalog | GET /libraries, POST /libraries/{id}/books, POST /books/query, GET /books/search, GET /search, GET /collections, GET /collections/{id}/books |
| Collection editing | POST /collections to create. GET, PATCH and DELETE /collections/{id} to view or manage one. POST /collections/{id}/books/query pages within it. PUT or DELETE /collections/{id}/books/{bookId} changes membership. |
| Custom fields | Discover `custom-fields-v1`. GET /books/{id}/custom-fields returns fields, revision and canEdit. PUT the current revision and the complete fields array of {name,value} pairs. Each name must be unique, up to 64 characters. Values can be up to 500 characters. Send an empty array to clear. Reload on HTTP 409. |
| Custom field search | Include `{"customField":{"name":"Location","match":"contains","value":"North"}}` in a catalog, library or collection query or smart shelf rules. Use `exact` for equality. Only `contains` accepts an empty value. Matching happens before edition grouping and pagination. |
| Editions | Discover `book-editions-v1`. GET /books/{id}/editions returns the visible items, main ID and editing revision. POST /books/{id}/editions/search with `query` and zero-based `page`. An empty query requests suggestions. PUT /books/{id}/editions with the group `revision` and action `add` with `picks` of {id, revision}, `main` or `remove` with `id`, or `describe` with `id`, `editionName` and `firstPublished`. Administrators may also receive a `repair` offer with `count` and `revision`. Send action `repair` with that offer’s `revision` to unlink confirmed missing records. Reload on 409. |
| People | Standalone servers advertise `contributor-directory-v1` and `auth/me.canBrowseContributors`. GET /enve/contributors accepts `q`, `bookId`, `libraryId`, `role`, zero-based `page` and `size` (24 by default, at most 50). Use the returned `roles` keys. GET /enve/contributors/{id} accepts the same paging, library and role filters. Both reads respect library-scoped API keys. For POST /books/query or smart shelf rules, use `contributor` with `id` and optional `role` and `libraryId`. |
| Separate credits | When a profile returns `canAssign`, POST /enve/contributors/{id}/assign with the same paging and filters, the page’s `revision`, a `label` of up to 60 characters and `credits` containing one `bookId` and `role` per selection. An empty label returns credits to the original profile. Reload and review after a 409. |
| Duplicate metadata | Check `duplicate-metadata-merge-v1` and `canMergeMetadata` on the reviewed pair. POST /enve/duplicates/{scan}/review with `action: metadata-preview`, `ids` and destination `mainId`. For `metadata-apply`, add the preview’s `revision` and `fields` array of selected ready keys. A changed preview returns 409. GET /enve/duplicates/merges?page=0 lists your history, ten per page. POST /enve/duplicates/merges/undo with the entry’s `id` and current `revision`. |
| Combined copies | Standalone admins can check `duplicate-record-merge-v1` and the pair’s `canMergeRecords`. POST /enve/duplicates/{scan}/review with `action: record-preview`, `ids` and `mainId`. Respect `requiredMainId` when set. Preview returns `verification.method` with `epub-files`, `audio-streams`, `pdf-pages` or `comic-images`. The last two include `verification.pages` and advertise `duplicate-pdf-verification-v1` or `duplicate-comic-verification-v1`. A timeout (408), changed file (412), size limit (413) or failed comparison (422) requires a fresh review. For `record-apply`, include the preview’s `revision`. GET /books/{bookId} keeps its original ID and adds `recordMerge.mainId` and `recordMerge.items` for available copies. GET /enve/duplicates/records?page=0 lists ten active combinations per page. POST /enve/duplicates/records/undo with `id` and the current `revision`. |
| Duplicate review | Check `duplicate-review-v1` and `canReviewDuplicates`. GET /enve/duplicates/libraries lists available libraries. POST /enve/duplicates/scan with `mode`, `query` and optional `libraryId`. Use GET /enve/duplicates/{scan} with `category` and `page`. POST /enve/duplicates/{scan}/review takes `ids` plus a `review`, `compare`, `dismiss`, `restore` or `group` action. Grouping takes the preview’s `revision` and a `mainId`. When review returns `canConsolidate`, send `storage-preview` with the pair IDs and the source book’s `mainId`. Send `storage-apply` with the same IDs, source and the preview’s `revision`. |
| Grouped browsing | Set `groupEditions: true` on catalog, library, collection or smart shelf POST queries to group before pagination. Cards include `editionCount` when several matching editions are available. The default lists each edition. Grouped queries support up to one million matching IDs and 18 MiB of ID data. |
| Catalog filters | With `catalog-facets-v1`, GET /books/facets/{field} accepts zero-based `page`, `search` for names and `q` for books. Fields include tag, author, series, genre, narrator, publisher, language and mood. Results include name, bookCount and hasMore. Pass named fields as query parameters and repeat `tags` to narrow results. Use `{"facets":{"author":"Avery Lane","genre":"Atlas"},"tags":["Navigation"]}` in book queries or smart shelf rules. |
| Exclusions and ranges | With `catalog-constraints-v1`, use `{"exclude":{"tag":["Read"],"genre":["Mystery"]},"ranges":{"publishedYear":{"min":2020},"pageCount":{"max":300}}}` in book queries or smart shelf rules. Use arrays for excluded names, up to ten in total. Bounds are inclusive integers. Supported ranges are `publishedYear` (1–9999), `pageCount` (1–2147483647), `fileSizeKiB` (0 or more) and `ageRating` (0–255). For suggestions repeat `exclude.tag` or another field and pass bounds such as `min.publishedYear=2020&max.pageCount=300`. |
| Advanced smart shelves | Standalone servers advertise `smart-queries-v1`. Send `rules.queryDefinition` when creating or editing a private smart shelf. Preview through POST /books/query with `queryDefinition` and normal pagination. See [grouped rules](#create-a-smart-shelf-with-grouped-rules). |
| Smart shelves | GET /books/tags, GET and POST /smart-scopes, GET, PATCH and DELETE /smart-scopes/{id}, POST /smart-scopes/{id}/books/query |
| Public scores | With `provider-ratings-v1`, cards and details can include `googleBooksRating`, `applebooksRating`, `audibleRating` and `openlibraryRating`. Each has an `average`, a `sourceId` and an optional `count`. Submit the unchanged object from a match review. To remove a score, PATCH /books/{id}/metadata with that field set to null and the current metadata locks revision. Library settings accept `includeRatings`. |
| Reading status and rating | PATCH /books/{id}/status, PATCH /books/{id}/personal-rating |
| Standalone covers | With `cover-edit-v1`, editors receive `coverArt` in GET /books/{id}. PUT /books/{id}/cover accepts raw image bytes. DELETE restores the source. Both require `If-Match` with the quoted `coverArt.revision` and return the updated cover state. Reload on HTTP 412. Catalog rows include `hasCover` so clients can skip missing images. |
| Standalone cover refresh | Discover `cover-refresh-v1`. GET /enve/admin/metadata/libraries/{libraryId} for `choices.coverProviders`. PATCH that path with the saved `revision`, `coverMode` (`off`, `missing` or `replace`) and ordered `coverOrder` provider IDs. Job proposals use `cover` or `audiobookCover`. The job owner can preview the JPEG at GET /enve/admin/metadata/jobs/{jobId}/covers/{bookId} and select the field in the existing review request. A changed edition, cover or policy returns 409. |
| Standalone cover search | Check `cover-search-v1` and `coverArt.searchProviders` for `OpenLibrary`. POST /books/{id}/cover/search with `query` and optional `author`, or `work` set to a result key for alternate artwork. Optional `offset` pages through up to 20 works or 100 work covers, eight at a time. Check `more` before advancing. POST /books/{id}/cover/preview with `key` and optional `thumbnail: true` returns a base64 `jpeg`. Save the decoded full image using the cover PUT route. Changing the per-library `allowCoverSearch` setting requires the current metadata policy revision. |
| Files | GET /books/{id}, GET /books/{id}/cover, GET /books/files/{fileId}/download |
| Sync | GET /enve/hearth, POST /enve/positions, GET and PUT /reading-progress, DELETE /reading-progress/{fileId} |
| Kobo shelves | GET /enve/kobo-shelves returns choices and their revision. PUT sends that `revision` and the selected IDs in `collections` and `smartScopes`. Reload on HTTP 409. |
| Kobo mark sharing | GET /enve/kobo-mark-settings returns `sendMarks` and `revision`. PUT sends both fields. Reload on HTTP 409. |
| Kobo delivery | Discover `kobo-delivery-v1`. GET /enve/kobo-delivery-settings returns `mode` (server, kepub or epub), `limitMiB` (integer 1–100), `hyphenate` (boolean), `revision` and `copies` (read-only count of recorded downloads on active keys). PUT the first four fields. Reload on HTTP 409. |
| Kobo progress | GET /enve/kobo-progress-settings returns `twoWayProgressSync`, `automaticStatus`, `readingThreshold`, `finishedThreshold` and `revision`. PUT all five fields to save. Reload on HTTP 409. |
| Paired Kobo readers | Discover `kobo-pairing-v1`. GET /enve/kobo-keys includes `lastSync` in Unix milliseconds or `null`. PATCH /enve/kobo-keys/{keyId} with `created`, `previousLabel` and the new `label`. Reload on 409. |
| Kobo renewal | With `kobo-renewal-v1`, POST /enve/kobo-keys/{keyId}/renew with the current `created` and `expires` from GET /enve/kobo-keys plus the library `password`. Returns `id` and `expires` in Unix milliseconds. Reload on 409. Expired and revoked keys cannot be renewed. |
| Kobo Store | Check discovery for `kobo-store-sync-v1`. GET /enve/kobo-keys includes `storeSync` and `storeStatus` per key. PUT /enve/kobo-keys/{keyId}/store with `{"enabled":true}` or `{"enabled":false}`. |
| Kobo replacements | GET /enve/kobo-replacements returns pending copies and `nextCursor`. Pass it as `cursor` while non-null. After checking the e-reader, POST `deviceId`, `bookId` and `revision` to /enve/kobo-replacements/confirm. Reload and recheck the copy on HTTP 409. |
| Kobo activity | GET /enve/kobo-activity returns the latest requests with device label, time in Unix milliseconds, action, HTTP status, number of book changes on a sync page and whether another page follows. An interrupted connection appears as 499. Optional deviceId (from /enve/kobo-keys) and failures=true filter results before the 30-entry limit. |
| Narrator credits | With `narrator-credits-v1`, PATCH /books/{id}/metadata accepts an ordered `narrators` array of up to 80 names. An empty array clears the credits. The metadata lock and import field are named `narrator`. GET /books/facets/narrator lists individual names. |
| Chapter lookup | Check `audiobook-chapter-lookup-v1`. Administrators can PATCH /enve/admin/metadata/libraries/{libraryId} with `revision` and `allowChapterSearch`. When available, GET /books/{id} includes `chapterLookup` with `asin` and `region` for editors. POST /audiobooks/{id}/chapters/lookup with the ten-character ASIN in `asin`, `region` (us, uk, au, ca, de, es, fr, in, it or jp) and `chapterRevision`. Each preview in `variants` has `trimmed`, `runtimeMs`, `canUseTimings` and `chapters`. A stale revision returns 409. No matching chapters returns 422. Use the existing chapter write only after review. |
| Audiobook chapters | Discover `audiobook-chapters-v1`. PUT /audiobooks/{id}/chapters with the current manifest’s `chapterRevision` and `chapters` as 1–2,000 entries with `title` and `startMs`, or `null` to restore. Returns the updated manifest. Reload on 409. The media `revision` stays stable across chapter edits. |
| Adaptive playback | With `audio-adaptive-v1`, GET /audiobooks/{id}/manifest may include `hlsUrl`. Use the same session cookie or bearer header for the master playlist, variants and segments. The playlist spans the whole audiobook at 64, 96 and 128 kbps AAC. Use the asset start times to convert the global playback time to the asset and position for progress updates. On 409 reload the manifest. Direct asset streams remain available. Requires FFmpeg and FFprobe on standalone Enve Library. No compatibility modes are required. |
| Playback | GET /audiobooks/{id}/manifest, GET /audiobooks/{id}/assets/{assetId}/content, GET, PUT and DELETE /audiobooks/{id}/playback-state |
| Browser audio compatibility | Discover `audio-compatible-v1`. POST /audiobooks/{id}/assets/{assetId}/compatible takes an empty body and starts or joins preparation. GET on that path returns 202 with `state: "preparing"` or 200 with `state: "ready"`. GET and HEAD with /content appended support byte ranges. The cache holds up to 24 tracks or 2 GiB, with one full conversion at a time. |
| Early playback | When `audio-window-v1` is available and preparation includes `windowMs`, POST to the same path with `/window` appended. Send `{"startMs":60000}` using a minute boundary within the track. A 200 response contains up to two minutes of MP3 audio. Add `startMs` to the section position when saving. Retry after 202 (source loading) or 429 (another section encoding). A 204 means the full track is ready at `/content`. |
| Audiobook exports | POST /audiobooks/{id}/export-m4b starts or rejoins a job. With `/{jobId}` appended, GET checks progress and DELETE cancels. GET `/{jobId}/download` consumes the ready file once. Check discovery for `m4b-export`. |
| EPUB speech | With `epub-speech-v1`, GET /books/{bookId}/files/{fileId}/speech returns the edition version, revision, available server voices and saved settings. PUT the version, revision, voice and speed with an optional position. Omit position to keep it or send null to clear it. A stale revision returns 409. |
| Speech passages | POST to the same path with /passages appended. Supply version, zero-based section and optional Readium anchor or zero-based from index (−1 for the last sentence). The response includes the target, chapter stamp and up to 32 Readium locators. Use section, sentence and stamp as the position. With `speech-audio-v1`, POST version, position and server voice ID to /speech/audio for a private WAV. |
| Book contributors | With `book-credits-v1`, standalone ebook and audiobook cards and details include nonempty `editors`, `translators`, `illustrators` and `coverArtists` arrays. Use `editor`, `translator`, `illustrator` and `coverartist` for facets. Editors can GET /books/{id}/book-credits on EPUBs and audiobooks for a read-only preview with the metadata revision. PATCH /books/{id}/metadata accepts up to 80 names per role, each up to 120 characters. |
| Comic contributors | With `comic-credits-v1`, catalog cards and details include nonempty arrays named `pencillers`, `inkers`, `colorists`, `letterers`, `coverArtists`, `editors` and `translators`. GET /books/facets/{field}, book queries and smart shelves use `penciller`, `inker`, `colorist`, `letterer`, `coverartist`, `editor` and `translator`. Editors can GET /books/{id}/comic-credits to preview file credits and the current metadata revision. PATCH /books/{id}/metadata accepts up to 80 names of 120 characters per role. Send an empty list to clear a role. Include the current locks revision and changed protection flags. |
| Comics | Check `cbz-reader-v1`, `cbr-reader-v1` or `cb7-reader-v1` for standalone format support. Load the book from the catalog or GET /books/{id}, then GET /books/{bookId}/files/{fileId}/pages for kind, version, count, direction and optional issue links. Append /{version}/{page} for the image. Pages and `text.page` in reading progress start at 1. Bookmark `page` starts at 0. |
| Marks | GET and POST /books/{id}/bookmarks, /books/{id}/annotations and /audiobooks/{id}/bookmarks. Filter EPUB marks with `readerFileId`. PATCH and DELETE by appending the mark ID. |
| Highlights | GET /annotations, /annotations/{id} and /annotations/books. GET /annotations/export with `format=md`, `csv` or `json`. Filter by `search`, `bookId`, `origins`, `hasNote`, `styles`, `colors`, `starred`, `needsReview=true` and `status=active` or `trashed`. |
| Highlight placement | With `annotation-placement-v1`, GET /annotations/{id}/passages for an approximate highlight. Follow `nextCursor` as `cursor` even on an empty page. POST /annotations/{id}/reattach with the chosen `chapter`, `start`, `match` and the highlight's `expectedUpdatedAt`. A 409 requires a refresh. |
| Highlight sync | With `annotation-sync-v1`, GET /annotations/{id}/sync returns the current `updatedAt`, placement quality and per-connection states. POST /annotations/{id}/sync/retry with `expectedUpdatedAt` and the selected row's `retryToken` to queue delivery. Only eligible rows include a token. Refresh on 409. |
| Highlight changes | POST /annotations/bulk with `ids` and `action` (trash, restore, star, unstar or restyle). POST /annotations/{id}/restore or DELETE /annotations/{id} to permanently delete a trashed highlight. Send `expectedUpdatedAt` on a mark PATCH to detect conflicting edits. |
| Personal | GET /enve/notebook, GET and PATCH /books/{id}/personal-note, GET /enve/queue, PUT and DELETE /enve/queue/{id}, PUT /enve/queue/{id}/order |
| Journal | GET and POST /books/{id}/journal, PATCH and DELETE /books/{id}/journal/{clientId}, POST /books/{id}/journal/{clientId}/restore, POST /books/{id}/journal/import |
| Activity comparisons | Discover `activity-insights-v1`. GET /enve/activity-insights accepts days (1–365, default 30), timeZone or offsetMinutes (UTC minus local), and optional libraryIds. Returns current and previous date ranges, seconds by format and activeDays, daily totals in days and comparisons in genres. The current period also includes 24 local hours with seconds by format, months with finishCount and totalFinishes. On HTTP 422 shorten the range. Both periods together allow 500 books and 100,000 active spans per format including the lookback for sessions crossing midnight. The current period allows 100,000 finish records. |
| Goals and statistics | PATCH /users/me/settings, GET /dashboard/widgets/reading-goal, GET /enve/reading-statistics, GET /user-statistics/{measurement} |
| Bulk metadata | Discover `bulk-metadata-v1` and check `canBulkEditMetadata` on GET /auth/me. POST /books/metadata/bulk/preview with up to 50 distinct IDs, e.g. `{"bookIds":[1,2],"changes":{"tags":{"action":"add","value":["Navigation"]},"publisher":{"action":"clear"}}}`. PUT /books/metadata/bulk with the same body plus the returned `revision`. Preview again on 409. Check each returned item's status. |
| Bulk fields | Use `set` or `clear` for `publisher`, `seriesName`, `seriesTotal`, `language`, `contentRating`, `ageRating` and `publishedDate` (YYYY-MM-DD). Lists of `authors`, `genres`, `moods` and `tags` also accept `add` and `remove`. Omit `value` for `clear`. |
| Series | Discover `series-gaps-v1`. GET /books/series accepts `search`, `gaps=1`, `library`, `format` and zero-based `page`. Enve checks eight series at a time before filtering for gaps. Follow `hasMore` even after an empty page. |
| Series groups | On servers advertising `series-labels-v1`, series search also matches labels. Pass the returned `label` to GET /books/series/volumes. Omit it for the original group. When `canAssign` is true, POST /books/series/assign with the same query string and a body containing `revision`, `bookIds` from this page and the destination `label` (up to 60 characters, empty for the original). Review again on 409. For POST /books/query and smart shelves, combine `facets.series` with `seriesGroup` containing `label` and optional `libraryId`. |
| Volumes | GET /books/series/volumes accepts the URL-encoded `series` name, `library`, `format` and `page`. Each page contains up to 25 volume numbers. A missing volume has an empty `editions` array. Check `summary.missing`, `summary.total` and `summary.uncertain`. Refresh on HTTP 409. |
| Catalog export | Discover `catalog-export-v1`. POST /enve/catalog-export/preview with `source` containing `kind` (`all`, `library`, `collection`, or `smart`) and `id` for named views, `filters` matching the catalog query, and `format` (`csv` or `json`). Add up to 50 `ids` for a selection, `columns` for visible fields, and optional `includeReading` or `includeContext`. The preview returns `rows`, `bytes` and `revision`. POST /enve/catalog-export/download with the same request plus `revision` to download the attachment. Preview again on 409. JSON uses the `enve-catalog-v1` schema marker. |
| Catalog import | Discover `catalog-import-v1`. With `position-migration-v1`, catalog export accepts `verifyPositions: true` when exporting JSON with reading data. The export preview includes an optional `positionSummary`. The import uses the resulting `positionProof` to verify each destination. With `mark-migration-v1`, add `includeMarks: true` to a JSON export to include active highlights and bookmarks. POST /enve/catalog-import/preview with `libraryId` and an `enve-catalog-v1` JSON `document`. The result gives a `plan`, match counts, reviewed candidates and an optional `incomingStatus` on each row. POST /enve/catalog-import/apply with the plan and `choices` containing `{row,bookId}` for included rows. GET /enve/catalog-import/history lists this account’s recent runs. POST /enve/catalog-import/{id}/undo reverses eligible changes. Preview again on 409. |
| Collection playlists | With `collection-playlists-v1`, GET `/collections/{id}/playlist?page=0` returns 25 entries per page. PUT to the same path with `revision`, zero-based `index` and `action` (`repeat`, `remove` or `move` with zero-based `to`). Reload on 409. JSON collection context uses one-based `positions` arrays. |
| Collection migration | Discover `collection-migration-v1`. Export JSON with `includeContext: true`. The import preview lists `collectionSources` and eligible `collectionDestinations`. Add optional `collectionMappings` with `{sourceId,destinationId}` pairs to the apply request. When `canCreateCollections` is true (`collection-import-create-v1`), use `{sourceId,createName}` for a new private list. The result includes `counts.createdCollections` when lists were created. If `collectionsPending` is true, POST /enve/catalog-import/{id}/collections/retry. Result counts track confirmed, existing, unconfirmed and skipped memberships. |
| Mounted folder metadata | Check `scanned-metadata-v1` and `canImportScannedMetadata` on GET /auth/me. POST /enve/metadata-import/match with `libraryId` and `document` set to `{"schema":"scanned-metadata-v1","format":"abs","after":0}`. Use `calibre` for OPF. The response includes `folderPage` with checked, missing and skipped counts. Pass its `next` as `after` until null. Each match replaces the account’s previous plan. Review and apply the current page first. |
| Audiobookshelf metadata files | Standalone capability `audiobookshelf-metadata-v1`. POST /enve/metadata-import/match with `libraryId` and `document` containing `{"schema":"audiobookshelf-metadata-v1","files":[{"title":"Coastal Almanac","authors":["Avery Lane"]}]}`. Accepts 1–250 book objects, up to 2 MiB each and 16 MiB per request. Use the catalog metadata review and apply endpoints. |
| Calibre catalog | Standalone feature `calibre-catalog-v1`. POST /enve/metadata-import/match with `libraryId` and the converted JSON as `document` using `schema` of `enve-catalog-v1` and `source` of `calibre`. Select fields explicitly, then use the shared review, apply and undo endpoints. Keep SQLite files local. |
| Calibre OPF | Discover `calibre-opf-import-v1` on standalone servers. POST /enve/metadata-import/match with `libraryId` and `document` containing `schema` set to `calibre-opf-v1` and `files` as an ordered array of XML strings. Filter out private fields before sending. File errors use one-based numbering. Use the returned zero-based rows with the shared review and apply endpoints below. |
| Series and contributor label migration | With `catalog-labels-v1`, set `includeLabels: true` for JSON catalog export. Each book has `catalogLabels` with optional `series` (name, label) and `credits` (role, name, label). A book can include up to 200 labeled credits. Administrators can select `["catalogLabels"]` alone for metadata review. Each field includes a `subject` and status of `change`, `same`, `kept` or `unmatched`. Apply the reviewed batch together. Review again after a 409. |
| Metadata import undo | Standalone capability `metadata-import-undo-v1`. When a run reports `canUndo`, POST /enve/metadata-import/{run}/undo-preview with `{}`. Review `restore`, `locked` and `changed` fields and the unavailable count. POST /enve/metadata-import/{run}/undo with the returned `revision`. A 409 requires a new preview. History includes `undo` counts after success. With `metadata-import-art-undo-v1`, new runs can also restore `cover`, `audiobookCover` and `catalogLabels`. Artwork previews describe sources without sending image bytes. Each label includes its subject. |
| Shared metadata import | Discover `metadata-import-v1`. POST /enve/metadata-import/match with `libraryId` and an `enve-catalog-v1` JSON `document`. POST /enve/metadata-import/review with the `plan`, up to 50 `choices` of `{row,bookId}`, selected `fields` and `mode` of `fill` or `replace`. POST /enve/metadata-import/apply with `review` and `allowReplace: true` when replacing existing values. GET /enve/metadata-import/history and POST /enve/metadata-import/{run}/resume retrieve or continue reports under current bulk edit and library access. |
| Cover migration | Discover `cover-migration-v1`. JSON catalog export accepts `includeCovers: true` and reports `coverCount`. The same flag in live Audiobookshelf metadata conversion accepts an optional `coverQuery` title filter. In metadata import, select available `cover` and `audiobookCover` fields. GET /books/{id}/cover?kind=audio prefers the audiobook cover. |
| Audiobookshelf backup | Discover `audiobookshelf-backup-import-v1`. POST /enve/sources/audiobookshelf/backup as an administrator with the archive as `application/octet-stream` and its content length. Percent-encode the exact username in `X-Enve-Source-User` for reading data, and optionally the source library name in `X-Enve-Source-Library`. Send `X-Enve-Include-Covers: 1` to include archive covers and optionally percent-encode a title filter in `X-Enve-Cover-Query`. The response contains a sanitized `document` and a `source` summary. |
| Reader access comparison | With `migration-readers-v1` and `source.canCompare` on the preview, POST /enve/admin/migration/readers using the same source access and libraries, `destination.audienceRevision` as `audienceRevision` and a zero-based `page`. Returns counts and up to 25 rows per page. Each server can have up to 10,000 accounts. |
| Reader links | With `migration-reader-links-v1`, POST /enve/admin/migration/reader-options with `destinationId`, `audienceRevision`, `query` and zero-based `page`. POST /enve/admin/migration/reader-link with the comparison request, its current `revision`, the row’s `sourceKey` and local `accountId` (null to unlink). A 409 requires another comparison. |
| Grant access | With `migration-reader-grants-v1`, POST /enve/admin/migration/reader-grant-preview with the comparison request, its `revision` and up to 25 `sourceKeys` from rows with `canGrant`. Display the returned library, book count, reader pairs and permissions. POST /enve/admin/migration/reader-grant-apply with the same fields plus the preview revision as `grantRevision` and `confirm: true`. Only the latest review in this session is valid for up to ten minutes. Preview again on 409. |
| Remove grants | With `migration-grant-history-v1`, GET /enve/admin/migration/reader-grants?page=0 for 25 active grants per page. POST /enve/admin/migration/reader-grants/undo with `page`, `revision`, selected `ids` and `confirm: true`. Check `canUndo` and leave at least one of each reader’s `libraryCount` assignments. Refresh the list on 409. |
| Grimmory reading import | Discover `grimmory-reading-import-v1` and check `grimmoryReadingImportOrigin` on GET /auth/me. Follow the direct reading import flow below under /enve/sources/grimmory/live. On preview, the optional booleans `includeSessions`, `includeMarks` and `includePositions` select activity, marks and resume data. Check `source.skipped` for omissions. PDF annotations can include zero-based `page` and `geometry` in points from the top left of the unrotated page. Each mark has either `rects` (x, y, width, height tuples) or `strokes` (lists of x, y points) and an ink `width`. Administrator media connections cannot be used here. |
| Direct reading import | Discover `library-reading-import-v1` and display `readingImportOrigin` from GET /auth/me. POST /enve/sources/library/live/libraries with `username` and `password`. POST /enve/sources/library/live with the returned `connection`, source `libraryId` as a string and numeric `destinationId` to get a catalog import preview. Apply selected rows through POST /enve/catalog-import/apply. POST /enve/sources/library/live/disconnect with `connection` to discard an unused sign-in. |
| Migration report | With `media-migration-report-v1`, POST /enve/admin/migration/preview returns an opaque `reportScope` for comparing pages. Editions can include `hidden`, `external` and `extraFiles`. The browser builds the report locally. With `media-migration-integrity-v1`, pass `verifyFiles: true` to receive `integrity` on managed copies. Values are `verified`, `missing`, `damaged`, `changed` and `unavailable`. |
| Migration comparisons | With `media-migration-comparison-v1`, flagged preview rows include `comparison` with the source identifiers, total and up to five local matches. POST /enve/admin/migration/decision with the preview credentials, library pair, `itemId`, `kind`, `revision` and boolean `skip`. Replace the row and saved selection with the returned `item` and `batch`. Recheck the preview on 409. |
| Private list recovery | Discover `club-list-recovery-v1`. GET /enve/admin/migration/closed-lists?page=0 returns ten of the current administrator’s lists per page. POST /enve/admin/migration/closed-lists/restore or /discard with `id`, `revision` and `confirm: true` in the same session. Restore requires zero unavailable picks. Refresh on 409. |
| Coordinated rollback | Discover `migration-rollback-v1`. Choose transfer rows with the same nonempty `rollbackGroup`. POST /enve/admin/migration/rollback/review with `runIds` and zero-based `grantPage`. Show the returned copies, clubs and page of 25 grants. POST /enve/admin/migration/rollback/apply in the same session with the review request, `revision`, `bookIds`, `clubIds`, `grantIds` and `confirm: true`. Send empty arrays for unchanged categories. Select only ready books and include their required `clubIds`. Only grants marked `canUndo` on the current page qualify. A successful response reports `hidden`, `closed` and `revoked` counts. Review again on 409. |
| Background transfer | Discover `media-migration-queue-v1`. POST /enve/admin/migration/queue with the preview credentials, source and destination libraries and 1–500 ordered `entries` containing `itemId`, `kind` and `revision`. HTTP 202 returns `id` and `runId`. GET /enve/admin/migration/jobs/{id} for the state, current bytes and per-edition results. A result with `review: true` has no `bookId` and needs a new comparison. GET /enve/admin/migration/sources includes the administrator’s latest queue while retained. POST /enve/admin/migration/jobs/{id}/stop to stop after this edition. |
| Transfer history | With `media-transfer-history-v1`, check `canMigrateMedia` or `canReviewTransfers` on GET /auth/me. The first copy returns a `runId`. Send it with each further copy in the same queue, up to 500 editions. GET /enve/admin/migration/transfers?page=0 lists 25 runs at a time. POST /enve/admin/migration/transfers/review with `runId`. POST /enve/admin/migration/transfers/apply with `runId`, `revision`, `bookIds` and `action` of `undo` or `restore`. Send only ready or hidden copies respectively. Review again on 409. |
| Saved media selections | Discover `media-migration-batch-v1`. POST /enve/admin/migration/preview returns `batch` for the current administrator, source account and library pair. POST /enve/admin/migration/batch with the same source access and libraries, `version` from the batch (null on creation) and `entries` containing page numbers and edition revisions. An empty array discards the batch. Re-preview the saved pages and confirm the current audience before submitting any copies. |
| Library media | Discover `library-media-import-v1` and check `canMigrateMedia` on GET /auth/me. GET /enve/admin/migration/sources lists configured sources for administrators. POST /enve/admin/migration/connect with `source` (`enve` or `grimmory`), `username` and `password` returns a session-bound `connection` and visible libraries. For audio, optional `chapterCount` on previews and completed copies reports the source markers. Zero indicates fallback to file chapters. Use the preview, copy and job routes below with `source` and `connection` in place of `apiKey`. Pass the source library ID as a string. POST /enve/admin/migration/disconnect with `connection` when finished. |
| Audiobookshelf supplements | With `audiobookshelf-supplements-v1`, a preview row with `kind: "ebook"` and `supplementary: true` represents a separate ebook. Pass the returned opaque `itemId`, `kind` and `revision` unchanged to copy or queue. The source title count includes the parent once. |
| Audiobookshelf media | In standalone mode, discover `audiobookshelf-media-import-v1` and check `canMigrateMedia` on `GET /auth/me`. POST /enve/admin/migration/preview with `apiKey`, source `libraryId`, numeric `destinationId` and zero-based `page`. For one reviewed edition POST /enve/admin/migration/copy with the same key and libraries plus `itemId`, `kind` and `revision`. HTTP 202 returns a job `id`. Poll GET /enve/admin/migration/jobs/{jobId} as the same administrator for `copying`, `completed` or `failed`, transferred bytes and the result. The latest job per account is available in memory. Re-preview after restart or an unconfirmed response. |
| Mixed Audiobookshelf editions | With `audiobookshelf-paired-editions-v1`, live and backup conversion can expand a source title into two rows. `source.books` counts original titles. When split, `source.editions` counts the resulting rows and `editionKind` distinguishes `audio` and `ebook` in the document and matching results. Use the row index for selections. |
| Audiobookshelf playlist | With `audiobookshelf-playlist-import-v1`, send `playlistName` with `includeReading: true` on live conversion, or URL-encoded `X-Enve-Playlist-Name` with the source username on a backup upload. Use 1–100 characters. Omit batch, cover and activity filters. The preview returns `source.playlistName`, `source.playlistEntries` and `source.skippedPlaylistEntries`. Missing or empty selections return 404 and ambiguous names return 409. |
| Audiobookshelf listening history | With `audiobookshelf-session-window-v1`, send `sessionWindow` on live reading conversion or `X-Enve-Session-Window` with a backup and username. Omit for all sessions, use `none` to skip, or pass an inclusive range such as `2024-01-01/2024-01-31`. Check `source.sessionWindow` before applying. Separate playlist and cover imports cannot use a range. |
| Audiobookshelf batches | With `audiobookshelf-import-batches-v1`, pass `batch` with integer `size` (1–2,500 or 1–50 with covers) and `number` (1–50,000) on live conversion. Use `X-Enve-Batch-Size` and `X-Enve-Batch-Number` on backup uploads. The response adds `source.batch` with size, number, total titles, pages and revision. Send that revision as `batch.revision` or `X-Enve-Batch-Revision` on subsequent requests to reject changed title IDs or size with HTTP 409. Empty batches return 404. |
| Audiobookshelf activity filter | With `audiobookshelf-activity-filter-v1`, send `activityOnly: true` with `includeReading: true` on live conversion or `X-Enve-Activity-Only: 1` with a source username on the backup request. Omit cover requests. Check `source.activityOnly` before presenting the filtered result. |
| Live Audiobookshelf | Discover `audiobookshelf-live-import-v1`. POST /enve/sources/audiobookshelf/live/libraries with `apiKey` to list accessible book libraries. POST /enve/sources/audiobookshelf/live with `apiKey`, optional `libraryId` and `includeReading`. The response provides the normalized `document` for review and a `source` summary. |
| Catalog tools | PATCH /books/{id}/metadata includes optional `seriesName`, `seriesNumber` and `seriesTotal`. Send `null` to clear a field. Book records expose the number as `seriesIndex`. POST /enve/libraries/{id}/scan starts a library scan. |
| Uploads | GET /enve/uploads/destinations. POST /enve/uploads with `libraryId`, `pathId` and `filename` in the query and the file as an `application/octet-stream` body. |
| Multi-track uploads | Discover `audiobook-upload-v1` and check the destination’s `audiobookUpload` limits. GET /enve/uploads/audiobooks lists unfinished books for this account. POST there with `{libraryId,pathId,title,tracks:[{name,bytes,lastModified}]}` in playback order to start or resume. Use modification times in milliseconds. The response includes `id`, `expiresAt` and zero-based `uploaded` indexes. |
| Upload recovery | Under /enve/uploads/audiobooks/{id}, GET the saved track list or DELETE the upload. PUT each missing file as `application/octet-stream` to /tracks/{index} with its exact length. POST `{}` to /finish for the new or existing `bookId`. |
| Library folders | Discover `library-folders-v1`. Administrators GET /enve/admin/libraries/{id}/sources for roots, assignments, scan status and revision. GET /enve/admin/libraries/{id}/sources/browse with `root`, relative `path` and optional `after` from the previous page’s `next`. POST to the sources collection with {revision,root,path,watch}. PATCH /enve/admin/libraries/{id}/sources/{key} with {revision,watch} or POST to its /remove action with {revision}. Refresh the list on conflict. |
| Changed editions | Discover `edition-changes-v1`. After a completed scan, the admin sources response includes `scan.pendingChanges`. GET /enve/admin/libraries/{id}/sources/changes with `reviewed=false` or `true` and zero-based `page`. Each page includes up to ten comparisons and `more`. POST to the same endpoint with `previousId`, `currentId`, `revision` and a boolean `reviewed`. Refresh stale comparisons on HTTP 409 and rescan if the source changed. |
| Server backups | With `server-backups-v1`, administrators GET /enve/admin/backups for availability, schedule, job and latest snapshots. POST {} to that path to create a snapshot. POST {} to /enve/admin/backups/{id}/verify or /enve/admin/backups/{jobId}/cancel. PUT /enve/admin/backups/schedule with revision, enabled, hour (0–23 UTC) and keep (1–30). |
| Administration | GET and POST /enve/admin/libraries and /enve/admin/accounts. PATCH by ID. Dedicated actions set naming patterns, remove libraries or accounts, and reset local passwords. POST /auth/password changes your own password. |
| Organized copies | Check `managed-filing-v1` and `canFileBooks`. POST /enve/admin/filing/preview with `bookIds` and `naming` set to `title` or `numbered`. Check each item, `requiredBytes` and `freeBytes`. POST /enve/admin/filing/apply with the same fields and the preview’s `revision`. Check per-file results. Preview again after a conflict, failed file or uncertain response. |
| File storage | Check `filing-sources-v1` and `canFileBooks`. POST /enve/admin/filing/source-preview with `bookIds`, `naming` and `source` set to `organized` or `managed`. Review each item’s `current` source, files and status. POST /enve/admin/filing/source-apply with the same body and `revision`. Only `ready` items switch. Refresh after a 409. |
| File relocation | Check `file-relocation-v1` and `canRelocateBooks`. GET /enve/file-moves/destinations lists available library folders. POST /enve/file-moves/preview with `bookIds`, `libraryId` and `folderId`. POST /enve/file-moves/apply with the same payload plus `revision`. Review again after HTTP 409. A standalone checksum failure returns HTTP 422 and leaves the batch unchanged. The response gives an outcome for each book. |
| Metadata settings | GET /enve/admin/metadata. PATCH /enve/admin/metadata/providers and /enve/admin/metadata/order accept the returned revision and specific changes. GET and PATCH /enve/admin/metadata/libraries/{libraryId} read and set a library policy. POST /enve/admin/metadata/libraries/{libraryId}/reset restores inheritance. |
| Standalone edition providers | Discover `edition-providers-v1`. PATCH /enve/admin/metadata/providers with `revision`, `enabled` and `id`. For `Audible` use a `domain` listed in `choices.settings.Audible.domain`. For `GoogleBooks` check `configured` first. Use `active` to check eligibility. Jobs can return `reasons` and `editions` on each proposal. The field names are `audibleId`, `googleId` and `narrator` (ordered names). |
| Match one edition | Discover `book-match-v1`. GET /books/{bookId}/match for providers and search defaults. POST /books/{bookId}/match/search with `provider` and either `identifier` or `title` and optional `author`. Results include confidence from 0 to 1, evidence and warnings. POST /books/{bookId}/match/review with `search` and `index`. POST /books/{bookId}/match/apply with `review` and a `fields` object containing the selected values. Only the latest search for an account is available, in its originating session, for 15 minutes. |
| Matching artwork | GET /books/{bookId}/match/thumbnail/{search}/{index} and /books/{bookId}/match/cover/{review} for private JPEG previews when artwork is available. |
| Quick Match | Discover `quick-match-v1`. Administrators POST /enve/admin/metadata/jobs with `libraryId`, the library policy `revision`, 1–50 unique `bookIds`, `provider`, `overrideDetails` and `overrideCover` booleans. Use the returned job ID with the metadata job endpoints. |
| Metadata jobs | GET /enve/admin/metadata/jobs lists jobs, with zero-based `page` in standalone mode. POST to this path with the saved library policy `revision` and either `bookId` or `libraryId`. GET by job ID for progress and pending matches. POST /enve/admin/metadata/jobs/{jobId}/cancel or /review with `proposalId`, `decision` and the selected `fields` for acceptance. Reload changed proposals on 409. |
| Failed lookups | Discover `metadata-recovery-v1`. GET /enve/admin/metadata/jobs/{jobId} can include `recovery` with remaining and partial counts, `retryAt` and up to ten items. POST /enve/admin/metadata/jobs/{jobId}/retry with `{}` for all or `{"bookId": 42}` for one. A 202 response contains the new review job. On 409 reload the original job. |
| Scheduled refresh | Discover `metadata-schedules-v1`. GET /enve/admin/metadata/libraries/{libraryId}/schedule for times, ownership and revisions. PATCH that path with `revision`, `policyRevision`, `enabled`, `time` (UTC HH:mm) and `batchSize` (1–500). POST both revisions to run now. A 202 response contains a scheduled job. Reload revisions after each change or run. |
| Protected fields | Check `metadata-locks-v1`. Editors get `metadataLocks` in GET /books/{id}. PATCH /books/{id}/metadata accepts `locks` containing its `revision` and `fields` mapping field names to booleans. Use `categories` for the genres lock. |
| Embedded file metadata | Check `embedded-metadata-v1` and `canEmbedMetadata` on the edition. Administrators GET /books/{bookId}/embedded-metadata for `revision`, `changes` and `canRestore`. POST to the same path with `{"action":"write","revision":"…","fields":["title"]}` or `{"action":"restore","revision":"…"}`. Review again on 409. Use the download ETag with If-Range to resume. The reading version stays stable through metadata edits. |
| EPUB and CBZ artwork | Check `embedded-cover-v1`. The file preview can return a `cover` change with JPEG data URLs in `beforeImage` and `afterImage`. A new EPUB cover has `added: true` and no prior image. For comics, show the one-based `page` and flag `fallback: true` when the first page is used. Show `coverNotice` if present. Only send `cover` after explicit selection. A changed catalog image invalidates the preview. |
| Audio file metadata | Check `audio-tags-v1` and `canEmbedMetadata`. The same preview adds `audio.trackCount`, `formats` and `bytes`. Each change includes `affected` and `mixed`. Artwork can include JPEG data URLs for review. Send selected change keys only. Re-fetch the manifest for new byte sizes after writing. Playback timing and asset IDs stay stable. Resume with the track ETag in `If-Range` to prevent mixing old and new bytes. |
| Embedded chapters | Check `audio-chapter-write-v1`. After saving library chapters, look for a `chapters` change in the embedded metadata preview. Its `before` and `after` lists contain changed tracks with `trackNumber`, `filename` and `chapters` containing `title` and file-relative `startMs`. Show `audio.chapterNotice` when present. Include `chapters` in `fields` only after review. Reload on 409. Restoring files leaves the shared chapter list unchanged. |
| Standalone sidecars | Discover `metadata-sidecars-v1`. Administrators GET /enve/admin/metadata/writeback for settings, status and revision. PATCH with `revision` and a `sidecar` object containing any of `enabled`, `writeOnScan`, `writeOnUpdate`, `includeCoverFile`. POST /enve/admin/metadata/writeback/run with `revision` and optional `failedOnly: true`. To restore a JSON sidecar, pass it as `document` to the shared metadata import. Honor the `optIn` flag on returned fields. |
| Integration writeback | Discover `metadata-writeback-v1` before GET or PATCH /enve/admin/metadata/writeback for original-file and sidecar settings. |
| Provider plugins | GET and POST /enve/admin/plugins to list or register. GET, PATCH and DELETE /enve/admin/plugins/{key} for one provider. POST /enve/admin/plugins/{key}/test checks its manifest. GET /enve/plugins lists metadata providers. POST /books/{bookId}/metadata/plugins/search and /lookup fetch candidate metadata. |
| Book requests | GET /enve/requests for available providers, request history and quota. POST /enve/requests/{key}/search returns candidates. POST /enve/requests/{key}/submit takes the ID of a candidate found by that account. Administrators use GET /enve/admin/requests and POST /enve/admin/requests/{requestId}/review to act on pending requests. |
| Request destinations | Discover `acquisition-destinations-v1`. Pass a `destinationId` from GET /enve/acquisition with the matching `kind` in POST /enve/acquisition/search. Omit it to use the eligible default. The candidate ID binds the destination. Administrators GET /enve/admin/acquisition/destinations and PUT the returned `revision` and full `destinations` list with `destinationId`, `enabled` and `preferred` for each entry. Choose one enabled default per active kind. Reload on HTTP 409. |
| Acquisition release selection | Discover `acquisition-release-choice-v1`. Administrators use GET /enve/admin/acquisition for pending requests and configured sources. POST /enve/admin/acquisition/{requestId}/releases with `indexerId` and `query`. POST /enve/admin/acquisition/{requestId}/review with `decision: "approve"` and a returned `candidateId`. The candidate expires after 30 minutes and can only be used by the administrator who searched for that request. |
| Acquisition replacement | Discover `acquisition-replacement-v1`. For an administrator and a request with `canReplaceRelease`, include its `revision` in the release search above. POST /enve/admin/acquisition/{requestId}/replace with the same `revision` and the chosen `candidateId`. The response includes `request` and `repeated`. Refresh after a 409. |
| Acquisition history | Discover `acquisition-history-v1`. Administrators can GET /enve/admin/acquisition/{requestId}/history for up to 30 stage changes. Pass `nextBefore` as `before` for the next page until it is null. Each event includes the attempt, status, time, message, source name and release summary. |
| Acquisition file selection | Discover `acquisition-file-choice-v1`. Administrators use GET /enve/admin/acquisition/{requestId}/files when a request reports `canChooseFile`. The response lists the destination, eligible files and unsupported archives. POST to the same path with a listed `candidateId` to queue the chosen file. Refresh the file list after a 409 if the source has changed. |
| Audiobook track selection | Discover `acquisition-track-choice-v1`. When GET /enve/admin/acquisition/{requestId}/files includes `tracks`, POST to that path with `title` (1–200 characters) and `trackIds` (2–500 distinct IDs in playback order). Use IDs from `tracks` for assembly and `files` for single-file imports. A 409 requires a fresh review. Replaying the accepted selection returns `repeated: true`. |
| Acquisition cancellation | Discover `acquisition-cancellation-v1`. POST /enve/acquisition/requests/{requestId}/cancel with an empty JSON object to cancel a request marked `canCancel`. The original requester or an administrator can cancel it. The response includes `request` and `repeated`. Poll history or the admin `transfers` list to follow `cancelling` and `cancelled`. |
| Acquisition import recovery | Discover `acquisition-import-recovery-v1`. Administrators can POST an empty JSON object to /enve/admin/acquisition/{requestId}/retry-import for a request marked `canRetryImport`. The response includes `request` and `repeated`. Poll history or the admin `transfers` list to follow `reconciling`, `restaging` and the subsequent upload or catalog result. Use /enve/admin/acquisition/{requestId}/recheck to renew the catalog check. |
| Direct acquisition | GET /enve/acquisition for indexers, destinations and your requests, POST /enve/acquisition/search for a configured indexer and edition kind, and POST /enve/acquisition/requests with the returned candidate ID. Administrators use GET /enve/admin/acquisition and POST /enve/admin/acquisition/{requestId}/review or /recheck. |
| Book delivery | GET /enve/delivery returns provider and recipient choices. POST creates providers or recipients, and PATCH updates them by ID. POST /enve/delivery/send queues an explicit `bookId`, `bookFileId`, `providerId` and `recipientId`. |
| Live updates | GET /enve/updates opens an authenticated server-sent event stream. `library` events tell clients to refetch their account data. |
| Library inboxes | With `library-inboxes-v1`, GET /enve/bookdrop?libraryId={id}&page=0. Omitting the ID selects the first accessible inbox. The response includes `inboxLibraryId` and the permitted libraries. Pass the same `libraryId` to rescan, preview and import. Use the IDs returned by GET /enve/tasks for per-library schedules. |
| Audiobook playlists | `audio-playlists-v1` indicates M3U and M3U8 support in folder scans and BookDrop. Combined upload manifests accept an optional positive integer `expectedDurationMs` on each track. Resumable uploads keep it in the saved manifest. An incomplete recording returns HTTP 422 with `incomplete_audio`. |
| Embedded track order | `audiobook-tag-order-v1` indicates automatic tag ordering in folder scans and BookDrop. Preview returns the resolved order with the existing track fields. |
| Grouped audiobook imports | Discover `bookdrop-audiobooks-v1`. A grouped queue row has one ID, a `trackCount` and the combined `fileSize`. Review that ID with the normal BookDrop preview. The item returns ordered `tracks` with `fileName`, `disc` and `track`. Submit the reviewed ID and revision once for the whole book. Fetch /audiobooks/{bookId}/manifest for the asset IDs and chapter timeline. |
| Manual track order | Discover `bookdrop-track-order-v1`. To combine an optional `audioGroup`, send its `id` as `groupId` with one member in `fileIds` and the current `page` on both preview and import. For previews with `canReorder`, include `orders` on import, for example `[{"id":17,"order":[1,2,0]}]`. Use the preview item ID and each zero-based track index exactly once. When `requiresOrder` is true, send the confirmed order even if unchanged. If a member changes, rescan and preview again. |
| BookDrop | Check `canAccessBookdrop` for inbox access and `canRequestBooks` for requests. GET /enve/bookdrop, POST /enve/bookdrop/rescan. Discover `bookdrop-review-v1` and POST /enve/bookdrop/preview with {page,fileIds,libraryId,pathId,pattern?}. The optional pattern is `title-author`, `author-title` or `series-number-title`. The response contains {revision,items}. POST /enve/bookdrop/import with the same selection and pattern, the returned revision and edits [{id,metadata}]. Review again on HTTP 409. |
| Standalone folder scans | Discover `library-scans-v1` and check `canScanLibrary` on the account. GET /enve/libraries/scans lists assigned libraries, progress, counts and bounded issues. Servers advertising `scan-exclusions-v1` return `excludedFolders` for skipped directory trees. POST /enve/libraries/{id}/scan starts or rejoins a scan. |
| Scheduled scans | Discover `catalog-tasks-v1` and check `canManageTasks`. GET /enve/tasks lists scan schedules and recent runs. POST /enve/tasks/{taskId} runs a scan. PATCH at the same path updates its `enabled` state and `cronExpression`. |
| Book delivery | Check `book-delivery-v1` and `canEmailBooks` on the account. GET /enve/delivery returns providers, recipients and limits. POST /enve/delivery/providers or /enve/delivery/recipients to create entries. PATCH or DELETE the entry by ID. Provider deletion is standalone only. POST /enve/delivery/send with `bookId`, `bookFileId`, `providerId` and `recipientId`. When the directory has `standalone: true`, include `fileVersion`, `recipientEmail` and `providerRevision` from the reviewed selection to reject stale sends with 409. HTTP 202 reports `accepted` after SMTP acceptance or `queued` in Grimmory mode. |
| Scoped API keys | Discover `scoped-api-keys-v1`. A session with `canCreateApiKeys` can GET or POST /enve/api-keys with `label`, `libraryId`, `days`, `password` and optional `download` on creation. PATCH /enve/api-keys/{keyId} with `paused` and `revision`, POST /enve/api-keys/{keyId}/rotate with `password`, `days` and `revision`, or DELETE /enve/api-keys/{keyId}. Creation and rotation return `{key, token}` once. A key can GET /auth/api-key for its library, download access and expiration in epoch milliseconds. |
| OPDS | GET /opds, GET and POST /enve/opds-keys, DELETE /enve/opds-keys/{keyId} |
| KOReader highlights | PATCH /books/{id}/files/{fileId}/koreader/{linkId} with `{"highlights":true}` to opt in. POST /api/koreader/annotations/{document} uses the same device key as progress. Send one operation per request. Use `hello` for the edition scope, `changes` for up to four edits or deletions, `after` for a page, `ack` after saving locally or `recover` after a lost reply. |
| KOReader progress | With `koreader-positions-v1`, GET /api/koreader/syncs/progress/{document} returns an ETag. On PUT /api/koreader/syncs/progress clients can send it as If-Match. Pull again on 412 or 409. Ordinary KOReader requests use the last pull or upload for that key and document. |
| KOReader browsing | With `koreader-browse-v1`, POST /api/koreader/catalog with `{"section":"facets","field":"series","page":0}`. Use the returned ID as `value` with the same field and section `title`. Optional `order` accepts title, authorName, seriesName, seriesNumber, addedOn or publishedDate. GET /api/koreader/catalog/{book}/cover returns an authenticated thumbnail of up to 1 MiB. |
| KOReader discovery | With `koreader-discovery-v1`, POST /api/koreader/catalog with `section` set to `discover`, a `files` array of up to 1,024 unique `{document, bytes}` pairs and zero-based `page` and `offset`. Use KOReader partial MD5 in lowercase hex. Repeat with the same files and both values from `next` until absent. Review matches across all pages before linking. For each confirmed match, POST to the same endpoint with `section` set to `link`, `method` set to `binary` and `id`, `fileId`, `version`, `document` and `bytes`. Both operations require catalog and download access. |
| KOReader catalog | With `koreader-catalog-v1`, include `"catalog":true` when creating a KOReader key. POST /api/koreader/catalog with a section and zero-based page. Sections include recent, title, continue, libraries, collections, smart, book and link. Follow `next` even on empty pages. GET /api/koreader/catalog/{book}/{file}/{version} requires download permission. |
| KOReader sessions | With `koreader-sessions-v1`, POST /api/koreader/sessions/{document} using the KOReader key. Send `{"hello":true}` for scope and latest start, or `events` with page, totalPages, started (Unix seconds) and duration (seconds). GET /books/{id}/sessions?page=1&pageSize=6 returns the signed-in user's history. |
| Other readers | GET and POST /enve/koreader-keys, GET and POST /enve/kobo-keys, GET and POST /books/{id}/files/{fileId}/koreader, DELETE /books/{id}/files/{fileId}/koreader/{linkId}. Device protocol endpoints use /api/koreader/ and /api/kobo/{key}/v1/. |
| Podcast discovery | Check `podcast-discovery-v1` and `canUsePodcasts`. POST /enve/podcasts/search with `{term, country, page}` (2–120 characters, two-letter region default US, page 1–5). Returns six items per page, up to 30 shows, with an account-specific `choice` and optional `showId` for subscriptions. POST /enve/podcasts/preview with `{choice}` to read the feed. POST /enve/podcasts with `{choice}` to subscribe or reopen. Search again on 404. Results stay in memory for up to ten minutes. Uncached searches are limited to eight per account and 18 per server per minute. |
| Podcast subscriptions | Check `podcasts-v1` and `canUsePodcasts` on the signed-in account. GET /enve/podcasts returns items and limit. POST there with {url}. POST /enve/podcasts/{showId}/refresh with {} or DELETE /enve/podcasts/{showId}. |
| Podcast episodes | GET /enve/podcasts/{showId}/episodes accepts page, pageSize (1–100), q and unplayed=true. Returns items, total, page, pageSize, show and refreshFailed. An episode has `cached: true` when the server holds a copy. GET /enve/podcasts/episodes/{episodeId}/stream or /download accepts one byte range. |
| Podcast automation | Check `podcast-automation-v1`. PATCH /enve/podcasts/{showId}/automation with `intervalHours` (0 to disable, or 1, 3, 6, 12, 24, 48, 168), `maxNew` (0–10) and `keep` (1–30). Send `password` on enrollment or renewal. The returned show and subsequent list responses include the `automation` settings, authorization expiry, next scheduled check and last outcome. |
| Podcast resume | GET or PUT /enve/podcasts/episodes/{episodeId}/progress. Send {positionMs, finished, revision}. On HTTP 409 read the latest position before changing it. |
| Hosted RSS | Check `hosted-feeds-v1`, `canManageHostedFeeds` and `canHostFeeds`. GET /enve/admin/hosted-feeds lists shares. POST accepts `kind`, `title`, `lifetimeDays`, `password` and `sourceId`, or `series` and `libraryId` when `kind` is `series`. For a labeled series include `seriesLabel`. PATCH by ID takes `password`, `lifetimeDays` and `rotate`; DELETE revokes. Only creating and rotating return `url`. The RSS enclosures accept HEAD and byte ranges. |
| Listening history | GET /enve/listening-week and GET /enve/listening-history accept an IANA timeZone or offsetMinutes (UTC minus local time). History accepts days (1–3650, default 30), endDate (YYYY-MM-DD through today), up to 50 repeated libraryIds, search (title or author), source, sort (newest, oldest or longest), page (from 1) and pageSize (default 20, maximum 100). |
| Listening downloads | GET /enve/listening-history/export?format=csv or format=json uses the same filters and ignores pagination. Reduce the range on HTTP 422 (over 100,000 candidate sessions, 500 distinct books or 500 chart sources). Narrow exports on HTTP 413 (over 10,000 sessions or 16 MiB). |
| Activity | POST /books/files/{fileId}/sessions, GET /books/{id}/sessions |
| Clubs | GET and POST /clubs, POST /clubs/join, GET /clubs/agenda, GET /clubs/reading/{bookId} and GET /clubs/{id}. The following paths are relative to /clubs/{id}. |
| Club membership | GET /members?after={userId} for hosts. POST /invite, /revoke-invite with `expiresAt` in milliseconds, /transfer with `userId` or /leave. |
| Club reading | POST /nominate, /vote, /start, /checkpoint, /discuss, /remove-post and /finish. Use `expectedCurrentPickId` on start, `expectedVote` on vote and `expectedProgress` on checkpoint or discussion writes to detect stale changes. |
| Club meetings | POST /meeting with `pickId`, `startsAt` and `checkpoint`. POST /attend or /cancel with `meetingId` and `pickId`. Include `attending` for RSVP. Send the reviewed `expectedStartsAt` and `expectedCheckpoint` for conflict detection. |
| Club reading lists | Discover `club-list-export-v1`. Hosts can GET /clubs/{id}/reading-list. With `club-list-import-v1`, POST /enve/club-import/preview with the JSON as `document` and a destination `libraryId`. POST /enve/club-import/apply with the same fields, the returned `revision` and selected `choices` containing `row` and `bookId`. This returns the new club’s `id`. |
| Club history | GET /archive, /archive/{pickId} or /reads/{pickId}/posts?checkpoint={level}. Use the returned `next` as `before` on the next page of past reads or posts. |

Read the catalog before sending file-only requests. The server binds each file ID to the reader's catalog and checks current visibility before serving it. The edition fingerprint uses file identity and metadata. An in-place replacement with identical metadata can evade detection. Reimport changed files under a new file ID. Keep one data directory per upstream instance. Protect and back up the entire directory while stopped. It holds private notes and upstream access and renewal tokens. Enve session tokens are stored as hashes.

## Limits and verification

See the [local verification report](VERIFICATION.md) and [service parity checklist](PARITY.md). The test suite uses temporary HTTP fixtures and SQLite databases. Full mobile app regression testing, automatic migration from earlier server databases, additional download clients, automatic import of ambiguously ordered or archive-only releases, two-way e-reader annotation sync, and integrations with external reading trackers remain outstanding.

## Source and licenses

The source export includes the Grimmory backend under `vendor/grimmory/backend` for the optional integration. To build it, use JDK 25 and run `./gradlew --no-daemon bootJar` there. Its JVM needs `--enable-preview --enable-native-access=ALL-UNNAMED`. Configure its MariaDB and file storage separately. Run `sh export.sh /absolute/path/to/new-directory` to assemble a fresh source tree and run its tests. Runtime data and environment files are excluded.

Enve Library is distributed under the [GNU AGPL v3](LICENSE). Keep the corresponding source available to network users at the version you deploy.

- Grimmory 3.6.0, based on revision `9b7772ce139f526640edd8cfd61bc5fe3b2c45f9`. Copyright 2026 The Grimmory Contributors. Includes work by BookLore and its contributors. [License](vendor/grimmory/LICENSE) · [Notice](vendor/grimmory/NOTICE) · [Enve changes](vendor/grimmory/ENVE-MODIFICATIONS.md)
- Enve Book Club, based on revision `3e5a99c18788bce3f5a85ae732e6082f651fae5d`. Copyright 2026 Isaac Lamb. The shared HTTP helpers provide input validation, invitation codes and filtering. [License](vendor/club/LICENSE) · [Notice](vendor/club/NOTICE.md) · [Third-party notes](vendor/club/THIRD_PARTY_NOTICES.md)
- Readium TypeScript Toolkit. [License and source notes](vendor/readium/NOTICE.md)
- KEPUB processing with kepubify, yauzl, pend, saxes and xmlchars. [Licenses](vendor/kepub/NOTICE.md)
- Mozilla PDF.js. [License](vendor/pdfjs/LICENSE)
- eSpeak NG provides local server voices. [License](vendor/espeak-ng/COPYING) · [Source](https://github.com/espeak-ng/espeak-ng)
- OpenID Connect uses [openid-client](vendor/oidc/openid-client-LICENSE.md), [oauth4webapi](vendor/oidc/oauth4webapi-LICENSE.md) and [jose](vendor/oidc/jose-LICENSE.md).
- Nodemailer 10.6.7 handles SMTP. [License](vendor/nodemailer/LICENSE) · [Source](https://github.com/nodemailer/nodemailer)
- [libmobi](vendor/libmobi/NOTICE.md) extracts DRM-free Kindle ebooks. [parse5](vendor/parse5/LICENSE) and [entities](vendor/parse5/entities-LICENSE) help convert older HTML to XHTML.
- yazl writes managed EPUB and CBZ archives. [yazl license](vendor/yazl/LICENSE) · [buffer-crc32 license](vendor/yazl/buffer-crc32-LICENSE)
- libarchive reads CBR and CB7 files. [License](vendor/libarchive/COPYING) · [Source](https://github.com/libarchive/libarchive)
- [Poppler](https://poppler.freedesktop.org/) utilities compare PDF pages in separate processes. [Source and license](https://gitlab.freedesktop.org/poppler/poppler)
- [Mutagen](https://github.com/quodlibet/mutagen) reads and writes audio tags in a separate Python process. [License](vendor/mutagen/COPYING)
- FFmpeg runs as a separate encoder. [FFmpeg license and source](https://ffmpeg.org/legal.html) · [Alpine package and build source](https://pkgs.alpinelinux.org/package/v3.25/community/aarch64/ffmpeg)

<small>Powered by Grimmory, Enve Book Club, Enve Book Player, Readium, PDF.js, kepubify, libarchive, Poppler, Mutagen, FFmpeg, Node.js and SQLite.</small>
