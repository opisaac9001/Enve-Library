<h1 align="center">Enve Book Club</h1>

<p align="center">A self-hosted home for your reading group.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-663399" alt="AGPL-3.0-only"></a>
</p>

<p align="center">
  <a href="https://envemedia.com/"><img src="https://img.shields.io/badge/Enve-Media-F5921A?style=for-the-badge" alt="Enve Media website"></a>
  <a href="https://discord.gg/Hw4nmXRehb"><img src="https://img.shields.io/badge/Discord-community-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Join the Enve Discord community"></a>
  <a href="https://buymeacoffee.com/envebookplayer"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=000000" alt="Support Enve on Buy Me a Coffee"></a>
</p>

For native Book Clubs, use the [Enve Library setup](../README.md#quick-start) and [club guide](../enve/GUIDE.md#book-club-connections). This directory documents the standalone service with its own accounts, API and storage.

Pick a book, set a reading plan, and talk about it as you go. Members can bring their own copy or read a copy shared by the host. The browser client runs on your server; no Enve app is required.

![The Lantern Society club home](screenshots/02-club-home.jpg)

[Screenshot gallery](screenshots/README.md) · [Setup guide](docs/hosting.md) · [API](protocol/BOOK-CLUB.md) · [Support](SUPPORT.md)

## Features

- Private clubs with invitations, unlimited-use welcome links, reading checkpoints, and optional progress sharing.
- Chapter discussions, quotes, predictions, and spoiler controls.
- Book nominations, voting, and a queue for upcoming reads.
- Reading sessions, meeting polls, calendar export, and in-app reminders.
- Personal shelves, a private journal, and a year in review.
- A browser reader for shared EPUBs, PDFs, and audiobooks.
- Connect the second catalog or Audiobookshelf with your usual username and password, or add an OPDS catalog.

The server stores its data in SQLite and keeps shared book files alongside it. Members do not give the club their personal library-server credentials.

## Screenshots

Browser screenshots use fictional readers and books. Click an image to open it at full size, or browse the [complete gallery](screenshots/README.md).

| Library picker                                                                                                                       | Discussion on mobile                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [![Club library with book covers, search, and format filters](screenshots/11-library-picker.jpg)](screenshots/11-library-picker.jpg) | [![Mobile club discussion with unread posts and a threaded reply](screenshots/12-mobile-discussion.jpg)](screenshots/12-mobile-discussion.jpg) |
| **Reading plans**                                                                                                                    | **Chapter discussions**                                                                                                                        |
| [![Reading checkpoints and shared progress](screenshots/03-reading-plan.jpg)](screenshots/03-reading-plan.jpg)                       | [![Chapter discussion with a pinned prompt](screenshots/07-chapter-discussion.jpg)](screenshots/07-chapter-discussion.jpg)                     |
| **Reading sessions**                                                                                                                 | **Books and reviews**                                                                                                                          |
| [![Scheduled session with RSVP and calendar export](screenshots/06-reading-session.jpg)](screenshots/06-reading-session.jpg)         | [![Book details, shelf status, and a review](screenshots/08-book-and-review.jpg)](screenshots/08-book-and-review.jpg)                          |
| **Reader profiles**                                                                                                                  | **Private journals**                                                                                                                           |
| [![Reader profile with posts and reviews](screenshots/09-reader-profile.jpg)](screenshots/09-reader-profile.jpg)                     | [![Private reading journal](screenshots/05-journal.jpg)](screenshots/05-journal.jpg)                                                           |

## Quick start

Use Docker Compose 2.24 or newer:

```sh
git clone https://github.com/opisaac9001/Enve-Library.git
cd Enve-Library/book-club
docker compose up --build -d
docker compose exec book-club node src/homelab/setup.mjs --name "Your name" --username you
```

The setup command prompts for a password and prints a recovery key. Keep the key somewhere safe, then open [localhost:8794](http://localhost:8794) and sign in. In **Admin**, invite your readers and choose who can host clubs. Open **Libraries** to connect Grimmory, Audiobookshelf, or OPDS without editing server files.

For a direct Node installation, use Node 24 or newer. No npm packages are needed to run the server:

```sh
npm run setup -- --name "Your name" --username you
npm start
```

Both installs listen on loopback by default. Follow [the hosting guide](docs/hosting.md#reach-it-from-other-devices) to configure HTTPS and access from other devices. That guide also covers catalogs, backups, and upgrades.

## Before you host

Registration is invitation-only by default. Progress sharing is optional, and journals and reading positions are private within the website and API. The server operator can still read the database and backups.

Share only books you have permission to distribute. The browser reader has [format and browser limitations](docs/reader.md), including no DRM support or in-book search. Some embedded browsers cannot display EPUB pages; members can download the copy instead.

The Node server provides the browser client and all hosting features. The optional Cloudflare Worker is API-only and does not support password sign-in or shared book files. See [runtime and client support](docs/integrations.md#runtime-and-client-support).

## Documentation

- [Running the server](docs/hosting.md)
- [Using a book club](docs/clubs.md)
- [Browser reader](docs/reader.md)
- [API and native clients](docs/integrations.md)
- [Protocol](protocol/BOOK-CLUB.md) and [OpenAPI](protocol/openapi.json)
- [Roadmap](ROADMAP.md)

## Development

```sh
npm test
npm run verify:release
```

The tests use disposable data. The release check exercises setup, permissions, browser sessions, shared files, and backup/restore. With Docker running, also run `node scripts/verify-release.mjs --docker`.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the source layout, browser fixtures, and Worker tests. Report vulnerabilities privately using [SECURITY.md](SECURITY.md).

## Community and support

Join [Discord](https://discord.gg/Hw4nmXRehb) to talk about Enve, share your setup, or ask for help. For bugs, include the steps to reproduce the problem and your server version. See [SUPPORT.md](SUPPORT.md) for where to post.

If you would like to support development, you can [buy me a coffee](https://buymeacoffee.com/envebookplayer). Enve Book Club is free and open source; donations are optional.

## Important links

| Resource              | Link                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| Enve Media            | [envemedia.com](https://envemedia.com/)                                                                        |
| Enve Book Player      | [Apps and downloads](https://envemedia.com/books/) · [Source](https://github.com/opisaac9001/Enve-Book-Player) |
| Book Club setup       | [Hosting guide](docs/hosting.md)                                                                               |
| Using Book Club       | [Club guide](docs/clubs.md) · [Browser reader](docs/reader.md)                                                 |
| Questions and ideas   | [GitHub Discussions](https://github.com/opisaac9001/Enve-Library/issues?labels=discussion)                     |
| Bugs and tracked work | [GitHub Issues](https://github.com/opisaac9001/Enve-Library/issues)                                            |
| General Enve support  | [Enve Support](https://github.com/opisaac9001/Enve-Support)                                                    |
| Community             | [Discord](https://discord.gg/Hw4nmXRehb)                                                                       |
| Support development   | [Buy Me a Coffee](https://buymeacoffee.com/envebookplayer)                                                     |
| Contributing          | [Contribution guide](CONTRIBUTING.md) · [Roadmap](ROADMAP.md)                                                  |
| Security              | [Report a vulnerability](SECURITY.md)                                                                          |

## License

Enve Book Club is licensed under [AGPL-3.0-only](LICENSE). Keep the license and attribution notices when redistributing it. Modified deployments should set `BOOK_CLUB_SOURCE_URL` to their corresponding source repository.

The browser reader uses Foliate, zip.js, and PDF.js. Their licenses, versions, and checksums are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the [vendor notices](public/vendor/NOTICE.md).
