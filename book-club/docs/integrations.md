# API and native clients

Start with [the protocol draft](../protocol/BOOK-CLUB.md) and [OpenAPI document](../protocol/openapi.json). An instance publishes its capabilities, registration policy and source link at `/v1/discovery` and its API description at `/openapi.json`. An independent client creates or signs in to profiles with `POST /v1/accounts` and `POST /v1/sessions`, keeps the bearer token, joins clubs, checks in, publishes progress with member consent, and reads or writes discussions and notes via the same API. Enve for iOS can discover and connect to multiple instances, sign in with passwords or recovery keys, and follow sign-up and club invitations. It shows the destination before requesting credentials and keeps each connection separate. Automatic progress sharing remains opt-in; library-provider credentials stay on the device. Administrators must grant host status before an app can create a club.

To allow a separately hosted browser client, set `BOOK_CLUB_WEB_ORIGINS` to a comma-separated list of its exact origins, such as `https://reader.example.net`. Such clients use bearer sessions; cookie credentials are never granted cross-origin. The bundled client uses the same origin as the API and needs no CORS setting.

## Runtime and client support

| | Homelab (Node + SQLite) | Cloudflare Worker (D1) |
| --- | --- | --- |
| Bundled browser client at `/` and `/reader/` | yes | no; the Worker serves only `/v1` |
| Password sign-in, browser cookie sessions, setup CLI | yes | no; recovery-key profiles and bearer sessions only |
| Catalogs, hosted copies, browser reader and saved places | yes | no |
| Backup, restore and upgrade check tools | yes | no; use D1's own export and Time Travel |
| Diagnostics | schema, storage, origin and proxy checks | accounts, registration and D1 migrations only |

`/v1/discovery` lists exactly what an instance offers, and clients should hide anything it does not list.

- **Browser.** The bundled client is the complete client for every feature listed in discovery. It works on one instance per address, sends no email or push notifications, and has the reader limits described in [Browser reader](reader.md).
- **Enve for iOS.** Connects to several instances and covers clubs, reading plans, check-ins, opted-in progress, discussion threads, nominations and polls, notes and club copies. Profiles, the social feed, shelves, the journal, reading moments, scrapbooks, sessions, meeting polls and administration are browser-only for now.
- **Enve for Android.** Uses the single instance set at build time and hides Clubs when none is set.

## Worker and native-client development

The Worker uses local D1 during development. Install its tooling, seed the database, and start it:

```sh
npm ci
npm run seed:worker
npm run dev
```

The local Worker listens on `http://127.0.0.1:8794` with the same defaults as production: invitation-only registration and new profiles as members. The seed command applies migrations, enables registration locally, and writes a test administrator’s recovery key to the ignored `.wrangler/seed/admin.json`. Run it once per fresh database. The conformance suite signs in with that key to promote its test hosts, and you can use it the same way for the native debug apps.

Pass `-- --persist-to DIR` to seed a separate state directory and start `wrangler dev` with the same `--persist-to`, setting `ENVE_CLUBS_ADMIN_SEED=DIR/seed/admin.json` for the tests.

Run `npm run test:worker` in a second terminal.

## Native clients

In current iOS builds, open **Settings → Book Clubs → Connect a Server**, enter the Book Club instance address or paste a welcome link, and sign in with that instance’s account. Book Clubs also opens from the Library’s More menu. Library-server accounts (Grimmory, Audiobookshelf and OPDS) are separate from the Book Club account.

The iOS debug app accepts `ENVE_CLUBS_SERVICE_URL=http://127.0.0.1:8794` in the simulator environment and adds that loopback address as a connected server. In Xcode, set it under Run → Arguments → Environment Variables. Without it, open Settings → Book Clubs and connect a server by its address or an invitation link; the app checks the address and shows it before asking for a sign-in. Hearth shows a Book Club Books row with the current reads from every server you are signed in to.

The native apps live in the separate [Enve Book Player repository](https://github.com/opisaac9001/Enve-Book-Player). Run the following native-client checks from its matching platform directory.

For the iOS flows, set `TEST_RUNNER_ENVE_CLUBS_UI_TEST_URL=http://127.0.0.1:8794`, select the `UISmokeTests` plan, and run `enveUITests/BookClubsUITests` on an iPhone Air simulator. New profiles are members, so the fixture signs in as the local administrator, creates sign-up invitations when registration is invitation-only, and promotes its test host before that host creates a club. Name the administrator with one of `TEST_RUNNER_ENVE_CLUBS_UI_TEST_ADMIN_SEED` (the path to the seed file above), `TEST_RUNNER_ENVE_CLUBS_UI_TEST_ADMIN_RECOVERY_KEY`, or `TEST_RUNNER_ENVE_CLUBS_UI_TEST_ADMIN_USERNAME` with `TEST_RUNNER_ENVE_CLUBS_UI_TEST_ADMIN_PASSWORD`. Use the username and password for an administrator that has a password, because restoring with its recovery key replaces the key. Tests that need the administrator are skipped without one. The hosted-copy tests read a catalog id from `TEST_RUNNER_ENVE_CLUBS_UI_TEST_HOSTED_SOURCE` or `TEST_RUNNER_ENVE_CLUBS_UI_TEST_AUDIO_SOURCE` and grant it to the test host. The two-server test also needs `TEST_RUNNER_ENVE_CLUBS_UI_TEST_SECOND_URL`, a second loopback instance with password sign-in, and an existing member there in `TEST_RUNNER_ENVE_CLUBS_UI_TEST_SECOND_USERNAME` and `TEST_RUNNER_ENVE_CLUBS_UI_TEST_SECOND_PASSWORD`.

For Android, build the debug app with `./gradlew :app:assembleDebug -PenveClubsServiceURL=http://127.0.0.1:8794` from the Android repository. Run `adb reverse tcp:8794 tcp:8794` for the test device, then install the debug APK. Book Clubs opens from the Library menu or an `enve-book://club/join?code=…` invitation. Both apps use the same accounts, memberships, invites, and reading plans.

## Cloudflare hosting

1. Create a dedicated D1 database and an HTTPS hostname for the Worker. Copy `wrangler.jsonc` to the ignored `wrangler.production.jsonc`, replace the local binding’s database name and ID, and configure the Worker route. Keep separate bindings and hosts for staging and production.
2. Apply `npx wrangler d1 migrations apply DB --remote --config wrangler.production.jsonc` against that database. Configure the `CLUB_MODERATOR_TOKEN` secret and the comma-separated `CLUB_BLOCKED_WORDS` with the maintained moderation list. Deploy with the production config after checking the target account and database. `GET /v1/health` verifies the Worker is reachable.
3. Registration on the Worker defaults to invitation-only and new profiles are members, like the homelab runtime. There is no password sign-in and no setup CLI for D1. Seed the first administrator without opening sign-up publicly: generate a 12-character code from the alphabet `A-HJ-NP-Z2-9` and its SHA-256 hex with `node -e 'const c=process.argv[1];crypto.subtle.digest("SHA-256",new TextEncoder().encode(c)).then(d=>console.log(Buffer.from(d).toString("hex")))' CODE`, insert it with `wrangler d1 execute DB --remote --command "INSERT INTO signup_invitations (id, code_hash, created_by, created_at, expires_at, max_uses, used) VALUES ('seed', '<hex>', NULL, <now ms>, <expiry ms>, 1, 0)"`, create your profile through `POST /v1/accounts` with that `invitation`, then promote it with `UPDATE accounts SET role = 'admin' WHERE id = '<your account id>'`. From there manage roles, invitations and policy through the `/v1/admin` API with that account's bearer token.
4. Optionally set the Xcode build setting `ENVE_CLUBS_SERVICE_URL` to the HTTPS origin. Enve for iOS then offers that instance as a connection the first time Book Clubs opens, and a member can remove it. The setting is not required on iOS: Book Clubs is always available to adult profiles, and members connect any instance by its address or an invitation. For Android, set the `enveClubsServiceURL` Gradle property to the same HTTPS origin; an unset property hides Clubs in the Android build. Host `books/clubs/join/` and its local JavaScript from the Enve website so recipients can tap an invite in Messages or another app. The invite code travels in the URL fragment, and the page opens it through Enve’s existing custom URL scheme. The iOS app shares that page only for the build-configured instance; invitations to any other instance carry its address in an `enve-book://club/join?origin=…&code=…` link.
5. Publish accurate privacy and support information for club data, verify recovery and deletion, and assign a person to check and resolve reports before offering discussion to users. The Worker exposes open reports to the moderator token at `GET /v1/moderation` and resolves a report with `POST /v1/moderation/{id}` and `{ "removePost": true }` or `false`. Use an operator-only HTTP client and keep that credential out of app builds and logs.

Accounts authenticate with bearer sessions or browser cookies and a separate printable recovery key. Only hashes are stored. A new club invite replaces the active invite, expires after seven days, and can be revoked by the host. The API accepts milliseconds since the Unix epoch for timestamps and versions progress sharing by read, member, and a new epoch when the sharing settings change.

`POST /v1/clubs/join` accepts a `code` and an optional `name` for that club. Omitting `name` keeps an existing club display name or uses the member’s Clubs profile name.
