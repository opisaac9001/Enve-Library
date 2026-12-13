# Enve Library guide

[Install and update](../README.md#quick-start) · [API access](../docs/APP_ATTESTATION.md) · [Source and notices](SOURCES.md)

## Folders

The default library folder is a read-only mount at `/books`. If your books are split between two directories, add each directory as a folder under the same server. Avoid scanning overlapping paths. For mixed ebook and audiobook editions, put the files for one title in a folder together and select the per-folder organization mode. Test a few titles before importing the entire library.

## BookDrop

Use Library Dock for incoming files. Keep any managed import destinations separate from the read-only media mount. Give the application write access only to the directories you intend it to manage. Make a backup before applying bulk changes.

## Accounts

One Enve Library login covers books, progress, personal shelves and clubs. Create regular accounts for daily reading, then assign library permissions. Club hosts can invite existing users. Joining a club never expands a user’s catalog permissions. Do not share administrator credentials.

## Find your way around

On the web, use the top bar or the [phone dock](screenshots/ReadingRoomPhone.png) to open Hearth, Discover, Listen, Clubs or Notebook. The button beside the logo opens the full sidebar, including libraries, collections, smart scopes and tools. Press **Ctrl+B** or **⌘B** to toggle it. Use **Ctrl+K** or **⌘K** for quick search. Dashboard and settings pages keep the desktop sidebar.

On [Hearth](screenshots/ReadingRoom.png), choose a book under **Also reading** to see its available formats and saved positions. Choose **Read**, **Listen** or **Read along** to resume that version. Choose the cover or title for details. If you haven’t started a book, Hearth shows a new arrival. Use the arrows beside **Recently added** to browse the shelf.

Open **Appearance** on Hearth to adjust the palette, brightness and artwork for missing covers. The examples here use Parchment with Vista artwork. A book with cover art keeps its own image.

## Open a book

The [book page](screenshots/Book.png) keeps **Read**, **Listen** and **Read along** in the same order as your positions change. The highlighted button is the most recently used format that’s still in progress. If there are multiple text editions, use the format menu to choose another copy. The audiobook player treats the tracks as one recording. **Listen again** starts a finished recording at the beginning.

Use **Peek** for a preview. Choose a tag to find related titles, open **My notebook** for private notes or choose **Read with a club** to nominate a title. On [narrow screens](screenshots/BookPhone.png), open the **Details** menu above the cover for Files, Reading Log, Highlights and any other tabs available to you.

To clear just one saved position, find the format under **Formats**, select its reset arrow and confirm. If you have enabled linked progress for a narrated edition, check that book’s sync settings before testing the formats independently.

## Check sync between devices

Use two devices with the same account. Choose a book with both an EPUB and an audiobook. Keep a second full recording in its own folder so it does not appear as an extra track.

1. Read to a distinctive line on the first device, then close the reader. Refresh the second device and open the same edition. Compare the passage. Page numbers and percentages can change with the screen size and type settings.
2. Move back a few pages on the second device and close it. Open the book on the first device. The newer position should win even though it is earlier in the book.
3. Play the audiobook, pause midway through a chapter and resume it on the other device. Open the ebook and check that the passage is unchanged.
4. For a test book, clear only the reading position. Refresh the other device and reopen the book. It should start on the first page while the audiobook still resumes where you paused.
5. Read a few pages, then finish listening. Refresh Hearth. The ebook should still open to your passage. If you manually mark the entire book as read, it leaves Continue reading.

If a position does not move, check that server sync is enabled for the current profile. Confirm the account and edition match, allow any pending offline updates to finish and reopen the book. A refresh leaves an active reader alone. For custom clients, see [position and conflict handling](PLAYER_API.md#resets-and-offline-changes).

## Discover and Up next

Open **Discover** from the top bar, phone dock or sidebar. Search across the libraries that appear on your shelves. Select a narrator’s name to find other books that match it. The filters and current page are part of the address, so you can bookmark a search.

Search for a tag in Hearth, Discover, the catalog or quick search. You can type `cafe` to match **Café**. To narrow the results to a specific tag, open [**Tags** in Discover](screenshots/Tags.png) or select a tag on a book. Type a few letters and press Enter to choose the first suggestion. Press Escape to close the picker.

Select up to ten tags together. Each book must have every selected tag. For example, choose **Listen**, set a two-hour limit and select **Mystery**. The number beside **Coastal** now counts only coastal mysteries you can finish in two hours. Remove any selected tag with its × or use **Clear tags** to keep just your search and format filters. If a bookmarked tag is unavailable, remove it to see results.

| Choose           | What you can open                                                        |
| ---------------- | ------------------------------------------------------------------------ |
| **Read**         | A book the built-in reader can open, including comics and PDFs           |
| **Listen**       | A standalone audiobook, including multi-track recordings                 |
| **Text + audio** | Both a readable book and a standalone audiobook, with separate positions |
| **Read along**   | An EPUB with embedded narration timed to the text                        |

For **Listen** and **Text + audio**, choose a maximum length to limit results by the whole recording at normal speed. Books with unknown track lengths appear under **Any length**. Use the arrow beside the main action to see other available formats and their saved positions.

Select the list icon on a Discover card to add it to **Up next**. Use the check mark to remove it. You can also add books from Listen or a book’s Details tab. Open **Up next** to move a book up, down or straight to the top. Removing a book from the list leaves the files and your progress alone.

Up next holds up to 100 books per reader. Your open browsers update when you change the list. Missing books and books you lose access to stay hidden. If you add a book when all 100 slots are occupied, the first unavailable entry makes room. When two editions merge, your list keeps the earlier spot.

## Audiobooks

In the browser, [**Listen**](screenshots/ListenPhone.png) collects books in progress, titles marked **Want to read** and recent additions. The week chart uses recorded listening time split at midnight in your account’s time zone. A seek changes your position without adding the skipped minutes to the chart. For older libraries, the chart fills in as players upload listening sessions.

Listen and Hearth update when a player saves or clears an audio position on your account. If the browser is hidden, it can wait until you return. This never seeks inside a book you already have open.

**If you lose the connection**, pause normally. The browser can hold up to 32 pending positions and listening sessions for up to seven days and retry when you reconnect or reopen the library. Use the same browser profile and stay signed in. Sign out to discard pending updates. If site storage is disabled, keep the player open until sync resumes. Streaming still requires the server.

If the player cannot check your saved position, select **Retry**. It waits for a response before playing. When an offline position conflicts with a different device’s saved position, reopening uses the server’s copy. This protects intentional rewinds and resets.

Choose **Replay** to hear the last few seconds again. It stops at the start of the current chapter. Use **Resume** for your exact saved position or **Listen again** to start a finished recording from the beginning. When track lengths are unknown, the player keeps the saved position within its track and omits estimates that depend on missing times.

On a book’s **Details** tab, select **Export as one M4B**, then **Download M4B**. The library uses your track order and chapter edits, embeds available artwork and encodes a new AAC copy at 96 kbps. Original audio stays in place. Exports require download permission and are unavailable to demo accounts. Reopen the same book and request the export again to resume checking an existing job. Cancel to discard it.

The server needs FFmpeg and writable temporary storage under its application data directory. Allow about 100 MB per hour of audio plus 128 MiB of free space. One recording encodes at a time, with a maximum of 2,000 tracks, 96 hours of audio and four hours of processing. Jobs expire after 15 minutes without a progress check. A finished file is available for one download within 15 minutes. Restarting the server clears unfinished and unclaimed exports.

## EPUB reader

Reflowable EPUBs open in Readium by default. Choose **Reader settings** to switch between pages and scrolling, change text size or pick a page color. Press Escape to show the controls, T for contents or B to toggle a bookmark. Select text to highlight it. Your reading position, bookmarks and annotations still use EPUB CFIs, so the change requires no conversion of saved marks.

The classic renderer still handles fixed-layout EPUBs, EPUBs with synchronized audio and older ebook formats. PDF, comics and audiobooks keep their dedicated viewers. For a reflowable book that fails to open, choose **Open with classic reader**. You can also append `?engine=classic` to a reader URL, or `&engine=classic` if the address already contains a query. This switch applies to that URL only.

### Read along

Choose **Read along** from Discover or Hearth, then start or resume narration. The player highlights the current passage. Select **Show controls** and **Restart this sentence** to hear it again. If playback is paused, restarting or moving to the previous or next sentence leaves it paused. Press Play when you're ready.

A narrated passage can span only part of a page. The page footer tracks the text, while the Read along action shows progress through the recording. An ordinary EPUB and MP3 together do not supply sentence timing.

## My notebook

Choose **Notebook** in the reading room or **My notebook** in the sidebar to see your journal entries, highlights, bookmarks and reviews together. Search by phrase, author or title, or choose an entry type. Select a cover or title to open the book. **Manage highlights** opens the annotation tools.

To write, choose **My notebook** on a book page, in the EPUB table of contents or beside a club discussion. Choose **New entry**, add an optional passage and a note, then **Save privately**. The entry belongs to your library account and book. It stays in your notebook if you leave the club. Switching back to the discussion never copies your note into a post. Save before closing the reader or refreshing the page. Unsent drafts live only in the current view.

Choose **Edit entry** to change the text. To remove an entry, choose **Move to trash** and confirm. To undo it, open the full notebook, select **Trash** under **Entry type** and choose **Restore**. Other readers cannot see your notebook through their accounts. The server operator has access to the underlying database and backups.

## Import notes

Before retiring an old server, export each reader’s notes from their own account. Keep the original files somewhere private. Each file can contain up to 20,000 entries and must be 8 MB or smaller.

| Where to export                                                                                                      | What comes across                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| In Enve Book Club, choose **Export my journal** and keep the version 1 `journal.json`.                               | Journal text, title, passage, location and entry date. A star marks favorites in the text. Dates use noon UTC, with future timestamps limited to the time of import. You can select [annual goals](#reading-goals) separately. Club activity stays in the original service. |
| In the previous notebook, choose **Export** and keep `notebook-export.md` with its original headings and separators. | Notes, quoted passages and chapter headings. The export lacks timestamps and precise locations, so Enve Library dates these entries at import and saves passages as journal quotes. Empty bookmarks are skipped.                                                            |

1. Sign in to your Enve Library account. Open **My notebook → Import notes** and choose the file. The browser reads it locally and searches your library for the current title. Check the skipped count for invalid, oversized or empty entries and repeated IDs.
2. Review one group at a time. All entries in the group start selected, including those on later pages. Deselect any you want to leave out. Choose the matching edition by cover, author, year or format. For an entry without a book, search for a title yourself or skip it.
3. Choose **Check entries**. The server compares the selected notes with your private journal without saving them. Review the counts for new notes, existing entries, items in trash and entries already saved against another book.
4. Choose **Import** to save the new entries, then move to the next book. You can stop after any batch of ten. Reopen the same export and check again to pick up where you left off. Your reading progress and club discussions stay unchanged.

![Checking two journal entries against a library edition](screenshots/JournalImport.png)

Imports leave your edits, trashed entries and earlier edition choices intact. Book Club entries are recognized by ID. Markdown has no entry IDs, so the importer compares the original title, chapter, passage, note and occurrence number. Editing the Markdown file can create new entries. Check your selection carefully for books that share a title.

[Phone preview](screenshots/MarkdownPhone.png) · [Edit or restore a note](#my-notebook)

## Reading goals

On Hearth, open **Set a goal** or **Manage goals**. Choose a year and enter a target of 1 to 1,000 books. Open the finished count to see your reading history for the year. The progress bar counts finishes recorded in Enve Library using the same library scope as the dashboard.

To bring over Book Club goals, open **My notebook → Import notes** and choose `journal.json`. You can use a file with only goals. Select the years to keep, review any targets they will replace and choose **Save selected goals**. Nothing is selected automatically. You can import the notes separately. The export includes targets and journal entries. It does not include the books you finished.

[![Choosing which yearly goals to save](screenshots/GoalImport.png)](screenshots/GoalImport.png)

A goal saved for a particular year overrides the dashboard default for that year, even if both numbers match today. Changing the default affects every year without its own goal. Select **Use default** to follow the default again or **Remove goal** if you have no default. The dashboard widget edits this year’s goal when it has one and the default otherwise.

[Progress on Hearth](screenshots/HearthGoal.png) · [Year selector on a phone](screenshots/GoalPhone.png)

## Magic shelves

Choose **Books I’ve written about** on Hearth to create a [private journal shelf](screenshots/JournalShelf.png). It includes books with at least one active journal entry. Moving the last entry to trash removes the book from the shelf. Restoring the entry brings it back.

On Hearth, choose a preset to create a private smart scope. To bring over a Magic Shelf, expand **Import shelf rules** and paste a filter group or an exported object containing `filterJson`. For example, this group finds titles containing Atlas.

```json
{
  "type": "group",
  "join": "and",
  "rules": [{ "field": "title", "operator": "contains", "value": "Atlas" }]
}
```

Choose **Translate and check**. Review the result count and any conversion notes, then name and save your shelf. Nested rules can use AND or OR. Some relative dates and rating scales are approximate. Unsupported conditions block saving. Source-specific shelf and library IDs must be rebuilt in the native filter editor. You can nominate a book from its detail page. Other club members cannot see your private shelf.

## Book Club connections

Sign in once to **Enve Library**. Open **Book Clubs** in the web sidebar or **Clubs** on Hearth. In a mobile build with integrated clubs, use an adult profile and the same Enve Library source you use to read.

- On iOS, open **Settings → Book Clubs** or **All clubs** on Hearth.
- On Android, open **Library**, tap the three dots and choose **Book Clubs**. Current club reads also appear on Hearth. Tap a card to open its discussion.
- If you have multiple libraries, select the one where the host created the club. Join with the 32-character code from the host. You each need your own account on that server and access to the book. Club membership does not grant either library or download permissions.
- To share a highlight from the current book, open **Contents → Notes** in the reader. On iOS, hold the highlight. Choose **Share with a Club**, pick an unlocked discussion, check the excerpt and send. Only the passage and the comment you enter for the club appear in the post. Your personal note stays private.

**Can discuss a book but can’t open the EPUB on a phone?** The native reader needs a local copy. Ask the administrator to check download permission for your account. If downloads are disabled, use the web reader or follow along with your own copy. Joining a club never changes the download policy.

An existing standalone club account remains separate. Its history and members do not move automatically. To switch a group, create a club in Enve Library and invite each reader. No standalone server is required for new clubs.

Codes expire after 48 hours, work once and are replaced when a host generates a new one. A ballot holds up to 50 choices. The host chooses the next read and an optional finish date. Starting a new book closes the previous discussion and resets votes.

Only club members with access to a book can see its title and discussion. The server checks the signed-in reader’s latest saved file position and audiobook percentage, using the further of the two. A finished book unlocks all checkpoints. Each unlocked checkpoint shows the 12 newest posts. **Older posts** moves back one page at a time. **Latest posts** returns to the newest page. The server checks access again for each page, even in archived discussions. If you use a print copy or another reader, open **Reading a print copy or another edition?** in the discussion. Set the last checkpoint you reached. The server uses the higher of this checkpoint and your saved progress for this discussion only. Choose **Use saved progress** to clear it. Refresh to pick up a newly saved position. Rewinding can close later checkpoints. Do not include spoilers beyond the checkpoint you select.

Hearth shows your clubs’ current books and upcoming meetings in local time. The host can set one meeting per active book. Select **Count me in** to RSVP, or **Going** to withdraw. Only the total and your own response appear. **Calendar** downloads a one-hour event with the checkpoint and a generic title. This is a snapshot. If the host cancels or changes plans, update your calendar manually.

The host can close the read without marking anyone’s book finished. In **Past reads**, choose a cover to revisit a discussion. Posting is closed and checkpoints still apply. Authors can remove their own posts and the host can remove visible posts. Leaving a club drops its votes, RSVPs and private checkpoints for your account. Your posts remain. The current host can leave after handing over the role.

### Transfer hosting

Open **Book Clubs** in a browser, choose the club and select **Transfer hosting**. Pick an active reader, check the display name and account number, then select **Confirm transfer**. The new host can invite members, manage meetings and start or archive reads. The previous host stays as a reader. The ballot, meetings and discussions stay with the club. Unused invitation codes expire immediately.

Only the current host can transfer the role. Shared accounts cannot take it on. If you administer the library, arrange the transfer before disabling a host’s account. The server blocks deletion while the account hosts a club with other members. Deleting a sole member’s account also deletes that private club.

[Preview the confirmation screen](screenshots/TransferHosting.png)

## Backups and recovery

Use a private backup location outside the Git checkout. The database holds accounts, reading history, club discussions, notes and related metadata. Keep the original `.env` with its encryption keys. Store a separate copy of the books and any writable import folders.

Before an upgrade, close readers and pause imports. From the checkout, stop the library service while leaving PostgreSQL running. This temporarily disconnects everyone. Replace the backup path with an empty directory on your backup drive.

```sh
umask 077
backup=/path/to/empty/backup
docker compose stop library
git rev-parse HEAD > "$backup/revision"
cp .env "$backup/.env"
docker compose exec -T postgres pg_dump -U library -d library -Fc > "$backup/library.dump"
docker compose run --rm --no-deps -T --entrypoint tar library -C /data -czf - . > "$backup/library-data.tar.gz"
docker compose start library
```

Check that each command succeeded. If the backup fails, restart the library and resolve the error before upgrading. Verify that the data archive opens and restore the database into a separate, empty PostgreSQL instance with the same extensions. Keep the last working backup until you have tested its replacement.

To recover, use an isolated host with the saved Git revision, original configuration, book paths and empty volumes. Start PostgreSQL first. Restore the database using `pg_restore --exit-on-error`, unpack the data archive into the library data volume and start the matching version of the app. Verify a login, book count, private journal entry, club discussion and both positions on a mixed title before switching readers over.

## Upgrading the preview

The default Compose project still uses `library-data` and `postgres-data`. Keep the original project name, encryption keys and database password. The library applies an additive migration for club records. It does not import MariaDB or standalone club records automatically.

1. Before updating, save your old revision, `.env` and configuration, then back up the main library, both legacy services, their databases and hosted copies. Have each reader [export their notes](#import-notes) before you stop the old stack from its original checkout. Keep the volumes.
2. Update to the new version and run `./enve/start`. Check the original book count and sign in with the main library account. Only the library and PostgreSQL should be running for this project.
3. Add any missing media folders. Scanning indexes files but cannot recover reading history. For an existing secondary catalog, use the migration settings with a copy of the source database, review user and file mappings and inspect the migration plan before applying it. Import Magic Shelf rules separately.
4. Create native clubs and invite existing library accounts. Each reader can now [import their notes](#import-notes) and [annual targets](#reading-goals). Standalone club history, polls, meetings and hosted books remain in the old service’s storage. Keep the [standalone software](../book-club/README.md) and backups available if you need these records. The [previous preview](https://github.com/opisaac9001/Enve-Library/tree/98bb60019a38b49e5cfc1679376e0c5fa9440758) documents its original setup.

For troubleshooting, inspect `docker compose ps` and `docker compose logs --tail=100 library postgres`. Remove private data and credentials before sharing logs.

## OPDS

In the main library, enable OPDS in settings and create a dedicated OPDS username and password. Use the full feed URL ending in `/api/v1/opds`. These credentials are separate from browser passwords.

## Kobo

Enable Kobo sync for the intended reader and select the shelves to publish. Follow the URL and device steps in that account’s Kobo settings. Use a reachable HTTPS address, save the original device configuration and treat the generated sync address as a credential.

## KOReader

In sync settings, create separate credentials and copy the server address displayed for that catalog to KOReader’s progress sync settings. Check the same edition on both devices before relying on the position. Use the account’s device list to retire a lost device.

## Metadata

Review provider order and language in metadata settings. Test one book before a bulk refresh. A refresh may replace manual edits unless the relevant fields are locked. Keep provider tokens and cookies in the administrator settings. Use a personal Hardcover token for the intended account. Revoke any token or Amazon session cookie that has been exposed. The mount protects book files, while metadata in the database can still change.

[HTTP provider configuration](../docs/METADATA_PROVIDERS.md) · [Building a provider](../docs/BUILDING_METADATA_PROVIDERS.md)

## Library plugins

In the main library, open request settings to inspect installed plugins and their source configuration. Use the plugin type supported by the relevant indexer. Review executable code and permissions before installing it. Use only sources you trust and are authorized to access. Keep credentials out of plugin files, issue reports and screenshots. For a missing integration, [submit a request](https://github.com/opisaac9001/Enve-Library/issues/new?template=feature_request.yml).

## Email setup

Configure SMTP host, port, TLS mode, sender and credentials for the selected service. Send a test message to yourself before inviting users. For book delivery, check the receiving device’s approved sender list and attachment size limit.

## Task manager

Check the task list for the last scan, its result and the next scheduled run. Avoid overlapping a bulk refresh with a large import. If a scan finds no books, verify the path inside the container, permissions and selected organization mode before retrying.
