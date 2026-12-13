# Running Enve Book Club

You need Docker with Compose 2.24 or newer, or Node 24 or newer. The service has no runtime npm dependencies. Data lives in one SQLite file and a folder of hosted copies.

## Install with Docker Compose

Clone this repository, then run:

```sh
git clone https://github.com/opisaac9001/Enve-Library.git
cd Enve-Library/book-club
cp config/compose.env.example .env  # optional configuration
docker compose up --build -d
docker compose exec book-club node src/homelab/setup.mjs --name "Your name" --username you
```

Setup creates the first administrator. It prompts twice for the password without echo and prints a recovery key once; store both privately. Open [http://localhost:8794](http://localhost:8794) and sign in. The first administrator must be created with this command. Setup refuses to run once one exists.

For a non-interactive setup, pipe the password: `printf '%s\n' "$PASSWORD" | docker compose exec -T book-club node src/homelab/setup.mjs --name "Your name" --username you --secrets-stdin`. To promote an existing recovery-key profile instead, add `--existing` and supply its recovery key on the first line (or at the hidden prompt) followed by the new password; the profile keeps its clubs, gains a username, and its earlier sessions are signed out.

The database and hosted copies live in the Compose `data` volume. Passwords are stored as scrypt hashes (N = 2^17, r = 8, p = 1); recovery keys and session tokens as SHA-256 hashes. The operator can still read everything else the service stores, including private notes and journals, so treat the volume and its backups as private.

## Install with Node

```sh
npm run setup -- --name "Your name" --username you
npm start                                    # listens on 127.0.0.1:8794, database ./data/book-club.sqlite
```

`BOOK_CLUB_DATABASE` chooses the SQLite file (pass the same path to setup with `--database`), `BOOK_CLUB_HOST` the listen address and `BOOK_CLUB_PORT` the port. Hosted copies go beside the database in a folder ending in `.hosted-books` unless `BOOK_CLUB_MEDIA_DIRECTORY` says otherwise. Migrations run on startup. `npm install` is only needed for the Worker tooling.

## Reach it from other devices

A new install answers on loopback only, and browser sign-in works only from a loopback address until a public origin is configured, so a session cookie never crosses the network by accident. Native and API clients use bearer tokens and are not limited this way, but they still send passwords, so use HTTPS for them too.

1. Put an HTTPS reverse proxy in front of the service; [config/Caddyfile.example](../config/Caddyfile.example) is a complete Caddy configuration for a proxy on the same host.
2. Set `BOOK_CLUB_PUBLIC_ORIGIN` to the exact origin members open, such as `https://club.example.net`. Over HTTPS the cookie becomes `__Host-` and `Secure` and the service sends `Strict-Transport-Security`. An `http://` origin is accepted for a trusted LAN, but then passwords and cookies travel unencrypted.
3. Set `BOOK_CLUB_TRUSTED_PROXIES` to the address the proxy connects from, as the service sees it, so sign-in throttling uses each visitor's own address. With Compose and a proxy on a Linux host this is usually the Compose network gateway (`docker network inspect enve-book-club_default -f '{{range .IPAM.Config}}{{.Gateway}}{{end}}'`), not `127.0.0.1`.
4. Restart with `docker compose up -d` and check **Admin → Diagnostics**; it warns about a missing origin, plain HTTP and a missing trusted proxy.

The browser builds invitation links from the address in its own location bar, so create invitations from the public address.

## Back up, restore and upgrade

`npm run backup -- --output <new folder>` writes a backup while the service keeps running: SQLite's online backup takes a consistent snapshot, and the hosted copies that snapshot refers to are copied beside it with a SHA-256 for every file. The folder appears only when complete. In Compose:

```sh
docker compose exec book-club node src/homelab/maintenance.mjs backup --output /data/backups/2026-11-30
mkdir -p ~/book-club-backups && docker compose cp book-club:/data/backups/2026-11-30 ~/book-club-backups/
```

Copy backups off the host and outside this source tree. The local `backups/` folder is also ignored by Git. A backup holds everything the service stores, including private journals and notes, reading positions, session and recovery-key hashes, and hosted book files. Keep it private. It excludes library connections, saved credentials, `.env` files and other configuration. Keep those separately and private. Browser connections are stored in `<database>.connections.json` with owner-only permissions; preserve that file to retain library IDs and host grants, or reconnect libraries and grant access again after restoring.

Restore only into a fresh location with the service stopped. The tool verifies the format, every file's size and hash, the layout and the database integrity, refuses links and unexpected files, and never replaces an existing database or a non-empty hosted-copy folder:

```sh
docker compose stop book-club
docker compose run --rm book-club sh -c 'mkdir -p /data/previous && mv /data/book-club.sqlite* /data/previous/ && node src/homelab/maintenance.mjs restore --from /data/backups/2026-11-30'
docker compose start book-club
```

For a direct install use `npm run restore -- --from <backup> --database <new path>` and pass `--media-directory` when hosted copies live elsewhere. A backup from an older version restores and is upgraded when the service starts; a backup from a newer version is refused.

To upgrade a Compose install:

1. Fetch the new version and run `docker compose build`.
2. Run `docker compose run --rm book-club node src/homelab/maintenance.mjs check` (for Node, `npm run check`). It opens the database read-only with the new build, lists the migrations it will apply, runs a quick integrity check, and fails if the database is newer than the build.
3. Back up with the running service as above.
4. Run `docker compose up -d`. Migrations run on startup; **Admin → Diagnostics** should report the schema as up to date.

Migrations only move forward, and an older build does not undo them; its `check` reports such a database as newer than the build. To roll back, build the previous version and restore the pre-upgrade backup into a fresh location.

## Catalog plugins

In **Admin → Libraries**, choose a service, name the connection, and enter its address:

- **Grimmory:** use your normal Grimmory username and password, then choose a library. This uses the native API; OPDS does not need to be enabled. If you prefer an OPDS user, select **Grimmory OPDS user** instead.
- **Audiobookshelf:** use your normal username and password, or select **API key**, then choose a book library.
- **OPDS catalog:** enter the full feed URL. Add a username and password only when the feed requires them.

These password sign-ins use local provider accounts; identity-provider/SSO sign-in is not included. Connections take effect immediately. **Test**, **Reconnect**, and **Disconnect** are available beside each connection. Disconnecting leaves copies already shared with clubs in place. Normal passwords are used only for sign-in; access and refresh tokens stay on the server. An expired or revoked refresh session requires reconnecting.

Administrators can browse connected libraries immediately. Grant hosts access under **Accounts and access**. **Allow hosts to share book files** starts off; enable it only for a library you want to share from. Grimmory's native connection can import supported primary EPUB, PDF, and single-file audio editions; folder-based audiobooks and comic archives are not imported.

### File configuration

Existing file-based catalogs still work and appear as read-only connections in Admin. Custom adapters use this method:

1. Copy `config/catalogs.example.json` to `config/catalogs.json` and `config/catalog.env.example` to `config/catalog.env`; both copies are ignored by Git. Keep only the entries you want.
2. Replace each example address with one the container can reach: a LAN address, or a service name only if you attach Book Club to that provider's Docker network.
3. **Grimmory:** enable OPDS in Grimmory, create an OPDS user that can see only the libraries you intend to share, and put its name and password in `GRIMMORY_OPDS_USER` and `GRIMMORY_OPDS_PASSWORD`. Use Grimmory's base URL; the plugin adds the OPDS path.
4. **Audiobookshelf:** create an API key under **Settings → API Keys** for a user who can see only the shared library (and may download, if hosts will share copies), put it in `ABS_CATALOG_TOKEN`, and set `libraryId` to the id in that library's Audiobookshelf address.
5. Set `BOOK_CLUB_CATALOG_CONFIG=/config/catalogs.json` in `.env`, run `docker compose up -d`, and grant the library to a host in **Admin**. An invalid file or an empty credential variable stops the service at startup; `docker compose logs book-club` shows why.

For Node, point `BOOK_CLUB_CATALOG_CONFIG` at the local file and export the credential variables in the service's environment.

| Plugin         | Configuration                                                                                                     | Capabilities                                                                                                                                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OPDS           | `type: "opds"`, URL of an OPDS 1 Atom or OPDS 2 JSON catalog                                                      | Navigate feeds, page through titles, and search when the catalog advertises search. Without a search endpoint, search filters the current feed page. [OPDS specifications](https://specs.opds.io/)                   |
| Grimmory       | `type: "grimmory"`, Grimmory base URL, `usernameEnv` and `passwordEnv` for a Grimmory OPDS user                   | Browse and search Grimmory's OPDS catalog. Enable OPDS in Grimmory and restrict the OPDS user's library permissions. [Grimmory OPDS setup](https://github.com/opisaac9001/Enve-Library/blob/main/enve/GUIDE.md#opds) |
| Audiobookshelf | `type: "audiobookshelf"`, Audiobookshelf base URL, `libraryId` for a books library, and `tokenEnv` for an API key | Browse and search the configured library using the permissions of that key. [Audiobookshelf API keys](https://audiobookshelf.org/docs/documentation/server-management/api-keys/)                                     |
| HTTP plugin    | `type: "book-club"`, the adapter endpoint URL and an optional bearer token or Basic credentials                   | Bring catalogs from another service using the [catalog adapter contract](../protocol/BOOK-CLUB.md).                                                                                                                  |

Saved credentials are never returned to a browser. Administrators see the addresses and library choices for browser-managed connections and grant individual hosts access in **Admin**. File-configured connections expose only their id, name and type. A granted host browses that library's titles from a club they host and may nominate or import from it; members never see a library catalog, only the titles and copies shared into their clubs. Revoking a grant stops new browsing and imports and prevents an import that is still running from publishing; copies already shared stay until the host or an administrator removes them from the reading. Source credentials, media URLs, cover URLs, and upstream identifiers stay on the homelab side of the connection.

## Host a copy for a reading

1. Enable **Allow hosts to share book files** when connecting a library, or set "shareFiles": true in its catalog configuration entry. The example config starts with file sharing off. Use catalogs and books you have permission to share.
2. In **Admin**, make the club's host a host, grant them the library, and allow copy sharing for their profile. Administrators can import without either grant.
3. As the club host, open **Library** in the browser, find the edition, and choose **Share ebook for current reading** or **Share audiobook for current reading**. You can also choose the copy while starting a new catalog reading.
4. Members can download from **Club copy**. Enve for iOS imports and links the copy using **Download Club Copy**. The browser downloads individual files with the session cookie, and the audiobook manifest gives compatible clients the track order.

The server imports the bytes once and keeps them beside the SQLite file in a directory ending in .hosted-books, including inside the Compose data volume. `npm run backup` includes both the database and the hosted files it refers to. Downloads work while the original catalog is offline. The host can remove access or publish a replacement. Copies stay available on archived readings until the host removes them or deletes the club, and previously saved downloads remain on members’ devices.

OPDS and Grimmory support direct same-origin EPUB, PDF, MP3, M4A and M4B acquisition files. Audiobookshelf uses its download permission and can import ordered multipart MP3/M4A/M4B audiobooks or a primary EPUB/PDF. Purchased, borrowed, indirect, and sample OPDS acquisition links are excluded. Set BOOK_CLUB_COPY_MAX_BYTES to override the 4 GiB per-edition limit. The SQLite reference runtime provides file hosting on one homelab instance.

## Browser sessions

The bundled client signs in through `POST /v1/browser/sessions`, which sets an HttpOnly, SameSite=Strict cookie (`__Host-book_club_session` over HTTPS) and never returns the token to JavaScript. Every non-GET request must carry the `X-CSRF-Token` value from `/v1/me` and an `Origin` header equal to the configured public origin, and any request with a JSON body must declare `Content-Type: application/json`. Sign-in attempts are throttled per username and per client address before any password derivation, failed sign-ins do not reveal whether a username exists, and a cookie token is never accepted as a bearer token or vice versa. Over HTTPS the service also sends `Strict-Transport-Security`.
