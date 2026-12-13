<p align="center">
  <a href="client/public/enve-library.svg"><img src="client/public/enve-library.svg" width="100" alt="Enve Library bookcase"></a>
</p>
<h1 align="center">Enve Library</h1>
<p align="center"><strong>A self-hosted home for your ebooks, audiobooks, comics and book clubs.</strong></p>
<p align="center">
  <a href="#quick-start"><strong>Install the server</strong></a> &nbsp; · &nbsp;
  <a href="https://apps.apple.com/us/app/enve-book-player/id6757518773">Book Player for iOS</a> &nbsp; · &nbsp;
  <a href="https://play.google.com/store/apps/details?id=com.enve.app">Book Player for Android</a>
</p>
<p align="center">
  <a href="https://github.com/opisaac9001/Enve-Library">Star Enve Library</a> &nbsp; · &nbsp;
  <a href="https://envemedia.com/">Enve Media</a> &nbsp; · &nbsp;
  <a href="https://discord.gg/Hw4nmXRehb">Join Discord</a> &nbsp; · &nbsp;
  <a href="https://buymeacoffee.com/envebookplayer"><strong>☕ Buy me a coffee</strong></a>
</p>

[![Enve Library in dark mode with separate reading and listening positions for The Glass Tide](enve/screenshots/ReadingRoom.png)](enve/screenshots/ReadingRoom.png)

Run Enve Library on your own server. Open a book in the browser, pick up the same edition in Enve Book Player and meet your club at the next chapter. **One account per reader** covers the catalog, saved positions, notebook and clubs.

Keep your place in the ebook and audiobook independently. If you’ve read 42% of a novel and listened to 27%, **Read** returns to your page and **Listen** returns to your track. For an EPUB with timed narration, **Read along** follows the words as you listen.

[Quick start](#quick-start) · [Connect iOS or Android](#connect-enve-book-player) · [Take a tour](#take-a-tour) · [Start a club](#start-a-club) · [Player API](#player-api) · [Enve apps](#more-from-enve) · [Support](#community-and-support) · [Credits](#credits-and-licenses)

## Quick start

You’ll need Git, a POSIX shell, OpenSSL, Docker Engine and Docker Compose v2.24 or newer. The default installation runs two containers, **Enve Library** and **PostgreSQL**. The web reader, audio player and book clubs run inside Enve Library.

**Already hosting a library?** [Back up your data](enve/GUIDE.md#backups-and-recovery) and [read the upgrade guide](enve/GUIDE.md#upgrading-the-preview) before updating. Scanning your books alone won’t restore reading history or earlier club discussions.

### 1. Create your configuration

```sh
git clone https://github.com/opisaac9001/Enve-Library.git
cd Enve-Library
./enve/setup
```

Setup creates a private `.env` file and a `books` folder. Save a secure copy of `.env`. It contains your database password, encryption keys and first sign-in token.

| If you want to                    | Set up your books                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Try a few titles                  | Put them in `./books`.                                                                                                                                       |
| Use an existing collection        | Set `BOOKS_HOST_PATH` in `.env` to the folder’s absolute path on the host.                                                                                   |
| Keep both formats under one title | Put the ebook and its audio tracks in one folder. Choose per-folder organization when adding the library. Keep a second full recording in a separate folder. |

### 2. Start the library

```sh
./enve/start
docker compose ps
```

The first run builds the web app and server from source. The startup script checks for a clean Git checkout so the app can link to its exact source revision. By default, only the host computer can reach the server.

### 3. Add your first books

1. Open [Enve Library on this computer](http://127.0.0.1:3000). Use `SETUP_BOOTSTRAP_TOKEN` from `.env` to create the administrator account.
2. Add a library. Select `/books` or a folder inside it. Docker mounts the host folder read-only at that path.
3. Scan the library, open **Hearth** and choose a cover. For a mixed-format title, check that both **Read** and **Listen** appear.
4. Create a regular account for each reader and grant access to the libraries they need.

[Sign-in preview](enve/screenshots/Welcome.png) · [Organize mixed editions](enve/GUIDE.md#folders) · [Manage imports](enve/GUIDE.md#bookdrop) · [Configure metadata](enve/GUIDE.md#metadata) · [Troubleshoot a scan](enve/GUIDE.md#task-manager)

## Connect Enve Book Player

Use **Add Source → Enve Library** on iOS or Android. The app connects directly to your server. The same connection opens Book Clubs in supported builds.

**[Apple App Store](https://apps.apple.com/us/app/enve-book-player/id6757518773) · [Google Play](https://play.google.com/store/apps/details?id=com.enve.app) · [GitHub releases](https://github.com/opisaac9001/Enve-Book-Player/releases) · [Player guides](https://envemedia.com/docs/)**

<p align="center">
  <a href="enve/screenshots/PlayeriOS.png"><img width="235" src="enve/screenshots/PlayeriOS.png" alt="Enve Book Player on iPhone showing the library in list view"></a>
  &nbsp;&nbsp;
  <a href="enve/screenshots/PlayerAndroid.png"><img width="230" src="enve/screenshots/PlayerAndroid.png" alt="Enve Book Player on Android showing the same books and positions in grid view"></a>
</p>
<p align="center"><em>The same library on iPhone and Android. Wild Letters is at 40% on both.</em></p>

1. On the host, point your reverse proxy at `http://127.0.0.1:3000` if you kept the default port. Set `ENVE_URL` in `.env` to the HTTPS address your phone will use and run `./enve/start` again.
2. Open that address in your phone’s browser. If you enter `127.0.0.1` on a phone, it points back to the phone itself.
3. In **Add Source → Enve Library**, enter the same address, including any path prefix. Sign in with your library account or use [single sign-on](enve/PLAYER_API.md#single-sign-on) if your administrator has enabled it.
4. Turn a page and close the reader. Refresh the same edition on your other device. Try the reverse trip by playing a chapter there, pausing and reopening the audiobook on the first device.

**Missing the Enve Library option?** Check that your installed player build includes it. Store releases can lag behind the source. [Check sync between devices](enve/GUIDE.md#check-sync-between-devices) or [troubleshoot sign-in](enve/PLAYER_API.md#discovery-and-sessions).

### What syncs

| Activity                           | What to expect on your other device                                                                                                                               |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Turn a page                        | Open the same edition to resume at the saved passage. Page numbers can change with the screen size.                                                               |
| Pause an audiobook                 | Resume at the saved track and time. Finishing the recording leaves the ebook’s place available.                                                                   |
| Switch devices after going offline | Let the first device send pending changes before clearing a position on the other. [How the server handles resets](enve/PLAYER_API.md#resets-and-offline-changes) |
| Rate a title                       | Your rating belongs to your account. It leaves the shared catalog metadata unchanged.                                                                             |
| Join a club                        | Open the club with the same account on the web or in a [compatible mobile build](#start-a-club).                                                                  |

### Other readers and devices

| Connect                                     | Where to start                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [OPDS](enve/GUIDE.md#opds)                  | Create feed credentials and use the catalog URL ending in `/api/v1/opds`.                                                      |
| [Kobo](enve/GUIDE.md#kobo)                  | Choose the shelves to send to your device.                                                                                     |
| [KOReader](enve/GUIDE.md#koreader)          | Set up progress sync with separate credentials.                                                                                |
| [Third-party apps](docs/APP_ATTESTATION.md) | Use authenticated sessions without a vendor signature. Library permissions and [API key scopes](docs/API_KEYS.md) still apply. |

## Take a tour

Move between **Hearth**, **Discover**, **Listen**, **Clubs** and **Notebook** from the top of the page or the [dock on your phone](enve/screenshots/ReadingRoomPhone.png). Open the menu beside the Enve logo to browse collections, manage your library or change settings.

| Find your next book                                                                                                                                          | Make a shelf of your own                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [![Hearth in Parchment with cover artwork and a search bar](enve/screenshots/Parchment.png)](enve/screenshots/Parchment.png)                                 | [![A saved Magic Shelf in the library](enve/screenshots/Shelf.png)](enve/screenshots/Shelf.png)                                                                                                              |
| **Hearth** brings current books, new arrivals, goals and club dates together. Choose **Appearance** to change the palette or the artwork for missing covers. | **Magic shelves** update as you read. Track the next unread volume in each series, new arrivals, unread audiobooks or your club’s current and past picks. [Import shelf rules](enve/GUIDE.md#magic-shelves). |

### Find a book for the time you have

[![Discover with a gallery of covers, format filters and searchable tags](enve/screenshots/Discover.png)](enve/screenshots/Discover.png)

Search **Discover** by title, series, author, narrator or tag. Choose **Text + audio** to find books with a separate recording, or **Read along** for EPUBs with synchronized narration.

Looking for a mystery you can finish on a two-hour drive? Choose **Listen**, set the maximum length to two hours and open [**Tags**](enve/screenshots/Tags.png). Pick **Mystery**. The count beside **Coastal** now tells you how many coastal mysteries fit the trip. Select both tags to see just those books. [See tag search on a phone](enve/screenshots/TagsPhone.png).

Save a book to [**Up next**](enve/screenshots/UpNextPhone.png) and move it to the top when you're ready. Your list is private and updates across open browsers. [See how to use Discover and Up next](enve/GUIDE.md#discover-and-up-next).

### Read and listen at your own pace

[![The Glass Tide with separate Read and Listen buttons, club nominations, notes and tags](enve/screenshots/Book.png)](enve/screenshots/Book.png)

Select a title under **Also reading** on Hearth, then open its cover. Each format shows its own progress. The highlighted button shows which unfinished format you used most recently. If you have several text editions, use the format menu to switch copies.

Choose **Peek** to sample the book without moving your place. Open **My notebook** to keep a private note or **Read with a club** to nominate the book for your group. [See the phone layout](enve/screenshots/BookPhone.png) or [connect Enve Book Player](#connect-enve-book-player).

For EPUBs with embedded timing, choose **Read along**, then **Play narration** or **Resume narration**. You can [restart a sentence](enve/screenshots/ReadAlongReplay.png) or move between passages while paused. [See narrated editions in Discover](enve/screenshots/ReadAlongProgress.png).

### Find your place in an audiobook

[![Listen with Honey Season paused in The orchard, time remaining and a week of listening](enve/screenshots/Listen.png)](enve/screenshots/Listen.png)

Open **Listen** to see the narrator, current chapter and time remaining. **Resume** goes straight to your saved spot. **Replay** takes you back up to 30 seconds within the chapter, even across track boundaries. Skipping ahead while paused updates your place without counting the skipped minutes as listening time.

Need a single file for a trip? On the book’s **Details** tab, choose **Export as one M4B**, then **Download M4B**. The export uses your track order and chapters and leaves the originals in place. [See Listen on a phone](enve/screenshots/ListenPhone.png) · [Export limits and connection recovery](enve/GUIDE.md#audiobooks)

### Read in the browser

![An EPUB open in Readium with the Enve reading controls](enve/screenshots/EnveReaderSettings.png)

Reflowable EPUBs open in Readium. Switch between pages and scrolling, adjust type and page color, or select a passage to highlight it. Existing bookmarks and reading positions keep their locations. Fixed-layout books, synchronized narration, PDFs, comics and audiobooks keep their specialized readers.

[Desktop reading](enve/screenshots/EnveReading.png) · [Reader on a phone](enve/screenshots/EnveReadingPhone.png) · [Keyboard shortcuts and compatibility](enve/GUIDE.md#epub-reader) · [Reader credits](client/public/readium-notices.txt)

### Keep a private notebook

[![Private notebook showing journal entries alongside book covers](enve/screenshots/Notebook.png)](enve/screenshots/Notebook.png)

Save a passage and a thought from the EPUB reader, a book page or a club discussion. Your notebook brings journal entries, highlights, reviews and bookmarks together across books. Search for a phrase, filter by entry type or open a cover to go back to the book. A journal entry stays private even when you write it from a club discussion.

[Notebook on a phone](enve/screenshots/NotebookPhone.png) · [Writing a private entry](enve/screenshots/Composing.png) · [Editing and restoring entries](enve/GUIDE.md#my-notebook)

### Bring your notes and goals with you

[Import a Book Club journal or Markdown notebook](enve/GUIDE.md#import-notes). Pick the right edition, review your notes and see which entries are already there before saving. On Hearth, choose **Books I’ve written about** to keep a private shelf of books with journal entries.

[Preview an import](enve/screenshots/JournalImport.png) · [Import on a phone](enve/screenshots/MarkdownPhone.png) · [See the journal shelf](enve/screenshots/JournalShelf.png)

Set a reading goal on Hearth or [bring your annual targets over from Book Club](enve/GUIDE.md#reading-goals). Pick the years you want to keep. Open the finished count to see the books behind it.

[![Hearth showing six books finished toward a goal of ten](enve/screenshots/HearthGoal.png)](enve/screenshots/HearthGoal.png)

[Choose goals to import](enve/screenshots/GoalImport.png) · [Edit a goal on a phone](enve/screenshots/GoalPhone.png)

## Start a club

On the web, open **Clubs**. In Enve Book Player, choose an adult profile and open **Settings → Book Clubs** on iOS or **Library → More → Book Clubs** on Android. If you have several servers, select the library where the host created the club.

| Choose a book together                                                                                          | Talk about a chapter                                                                         |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [![A club meeting with RSVP and calendar controls](enve/screenshots/Meeting.png)](enve/screenshots/Meeting.png) | [![Discussion in the EPUB reader](enve/screenshots/Reader.png)](enve/screenshots/Reader.png) |

1. **Invite readers.** Create a group in **Book Clubs**. Send each reader a single-use code. Membership does not grant access to books.
2. **Pick the next read.** Choose **Read with a club** from Hearth or a book page. Members nominate and vote. The host chooses **Start read**.
3. **Set a pace.** Schedule a meeting, pick a checkpoint and download a calendar event. Discussions open before reading and at 25%, 50%, 75% and 100%. If you read on paper, set a private checkpoint without moving your saved position.
4. **Keep the conversation.** Archive a finished read to revisit its discussion later. Use **Older posts** to page through a checkpoint. The same spoiler checks apply.

Hosting duties can change hands without losing the discussion. [Transfer hosting](enve/GUIDE.md#transfer-hosting) to another reader before leaving.

To share a passage from the mobile reader, open **Contents → Notes**, select a highlight and choose **Share with a Club**. On iOS, press and hold the highlight. Review the excerpt and your comment before sending. Your private note and exact reading position stay with you. [Read about privacy and access](enve/GUIDE.md#book-club-connections).

**Moving an existing club?** Invite readers to a new club on this server. You can [import personal journals and goals](#bring-your-notes-and-goals-with-you). Keep your previous server or a backup for historical discussions, polls, meetings and hosted copies.

<p align="center">
  <a href="enve/screenshots/ReadingRoomPhone.png"><img src="enve/screenshots/ReadingRoomPhone.png" width="30%" alt="Hearth on a phone"></a>
  <a href="enve/screenshots/EnveReadingPhone.png"><img src="enve/screenshots/EnveReadingPhone.png" width="30%" alt="An EPUB on a phone"></a>
  <a href="enve/screenshots/MeetingPhone.png"><img src="enve/screenshots/MeetingPhone.png" width="30%" alt="A club meeting on a phone"></a>
</p>

## Player API

To check that an address reaches Enve Library, open [the local discovery endpoint](http://127.0.0.1:3000/api/v1/enve) on the host or append `/api/v1/enve` to your library URL. The public response identifies the server as `Enve Library`, gives the API version and lists supported features.

| For client developers                 | Start here                                                                                                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discover routes and limits            | [Player route directory](enve/PLAYER_API.md#player-route-directory)                                                                                                          |
| Sign in and renew a session           | [Discovery and sessions](enve/PLAYER_API.md#discovery-and-sessions) · [Single sign-on](enve/PLAYER_API.md#single-sign-on)                                                    |
| Sync ebooks and audio                 | [Positions and playback](enve/PLAYER_API.md#resume-on-another-device) · [Refresh up to 50 downloaded books at once](enve/PLAYER_API.md#refresh-downloaded-books)             |
| Search the catalog and manage a queue | [Discover and Up next](enve/PLAYER_API.md#discover-and-up-next)                                                                                                              |
| Work with reader data                 | [Bookmarks, notes and goals](enve/PLAYER_API.md#bookmarks-private-notes-and-goals) · [Reading and listening statistics](enve/PLAYER_API.md#reading-and-listening-statistics) |
| Build club and audio features         | [Book Clubs](enve/PLAYER_API.md#book-clubs) · [Listening and export](enve/PLAYER_API.md#listening-and-export)                                                                |

Use the [full API guide](enve/PLAYER_API.md) for request examples and conflict handling. Check the server’s advertised features before offering optional actions.

## More from Enve

[Enve Book Player](https://envemedia.com/books/) is the mobile companion for this library. Explore the other independent projects at [Enve Media](https://envemedia.com/).

| App                                                    | Explore                       | Downloads and source                                                                                                                                                                                   |
| ------------------------------------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Enve Book Player](https://envemedia.com/books/)       | Audiobooks, ebooks and comics | [iOS](https://apps.apple.com/us/app/enve-book-player/id6757518773) · [Android](https://play.google.com/store/apps/details?id=com.enve.app) · [GitHub](https://github.com/opisaac9001/Enve-Book-Player) |
| [Enve Video Player](https://envemedia.com/videos/)     | Movies and TV                 | [TestFlight](https://testflight.apple.com/join/sRmVmrT4) · [Android](https://play.google.com/store/apps/details?id=com.enve.video) · [GitHub](https://github.com/opisaac9001/Enve-Video-Player)        |
| [Enve Music Player](https://envemedia.com/music/)      | Personal music libraries      | [TestFlight](https://testflight.apple.com/join/aGhRS7pc)                                                                                                                                               |
| [Enve RomM Player](https://envemedia.com/romm/)        | Retro games                   | [TestFlight](https://testflight.apple.com/join/ZATzDV4u)                                                                                                                                               |
| [Enve Game Master](https://envemedia.com/game-master/) | Tabletop adventures           | [TestFlight](https://testflight.apple.com/join/R6jvAgaq)                                                                                                                                               |
| [Enve Yosemite](https://envemedia.com/yosemite/)       | Trails and offline maps       | [TestFlight](https://testflight.apple.com/join/H2SmsqDT)                                                                                                                                               |

Also explore [Enve Notes](https://envemedia.com/notes/) for Markdown notes and [Enve Family](https://envemedia.com/family/) for a shared household calendar.

## Keep your library running

[Back up your books, `.env`, the `library-data` volume and PostgreSQL](enve/GUIDE.md#backups-and-recovery). Use a database-aware backup or stop the services before copying volumes. Read the [upgrade notes](enve/GUIDE.md#upgrading-the-preview) before updating.

```sh
git pull --ff-only
./enve/start
```

Use `docker compose stop` and `docker compose start` to pause and resume. For a failed start, inspect `docker compose logs --tail=100 library postgres`. Remove credentials and personal details before sharing logs.

[Install and migration checks](https://github.com/opisaac9001/Enve-Library/actions/workflows/enve-verify.yml) · [Hosting guide](enve/GUIDE.md) · [Editable SVG logo](client/public/enve-library.svg) · [Feature documentation](docs/README.md) · [Contributing](CONTRIBUTING.md) · [Report a security issue privately](.github/SECURITY.md)

## Community and support

- [Join the Enve Discord](https://discord.gg/Hw4nmXRehb) to compare setups and meet other readers. Visit the [community page](https://envemedia.com/community) or [FAQ](https://envemedia.com/faq).
- [Report a library bug](https://github.com/opisaac9001/Enve-Library/issues/new?template=bug_report.yml) or [suggest a feature](https://github.com/opisaac9001/Enve-Library/issues/new?template=feature_request.yml).
- For mobile issues, use [Enve Book Player support](https://github.com/opisaac9001/Enve-Book-Player/issues), [Video Player support](https://github.com/opisaac9001/Enve-Video-Player/issues) or [other Enve apps](https://github.com/opisaac9001/Enve-Support/issues).

If Enve Library has earned a spot on your server, [star the project](https://github.com/opisaac9001/Enve-Library) or [buy me a coffee](https://buymeacoffee.com/envebookplayer). Thank you for supporting Enve.

## Credits and licenses

Enve Library is an independent project built on the work of Grimmory, Enve Book Club and BookOrbit contributors. Thank you to everyone who wrote code, reported bugs, translated the interface and documented these projects.

Enve Book Player connects to the library for reading, listening and book clubs. Audiobookshelf, Silo Server, Komga, Storyteller and Silveran Reader inspired parts of the catalog, reading lists and playback controls. See the [source notes](enve/SOURCES.md) for the projects and revisions we used, and [Enve-Library-History](https://github.com/opisaac9001/Enve-Library-History) for the original commits and contributors.

Enve Library is distributed under the [GNU AGPL v3](LICENSE).

[Grimmory license](grimmory/LICENSE) · [Grimmory notices](grimmory/NOTICE) · [Enve Book Club license](book-club/LICENSE) · [Club notices](book-club/NOTICE.md) · [Third-party credits](book-club/THIRD_PARTY_NOTICES.md) · [Reader notices](client/public/readium-notices.txt) · [BookOrbit notice](NOTICE)

<sub>Powered by Grimmory, Enve Book Club, Enve Book Player, Audiobookshelf, Silo Server, Komga, Storyteller, Silveran Reader, Readium, Foliate, PostgreSQL, FFmpeg and Bookorbit</sub>
