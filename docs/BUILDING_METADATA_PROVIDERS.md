# Building a Metadata Provider

A metadata provider is a small web service that answers Enve Library's metadata searches from a source
it does not know: a regional catalogue, a fan wiki, a manga database, your own spreadsheet. Enve Library
calls it over HTTP and never runs its code, so you write it in any language, release it on your own
schedule, and nobody has to change Enve Library for it.

This guide takes you from an empty folder to a published image that anyone can add to Enve Library.
To add a provider someone else made, see [External Metadata Providers](METADATA_PROVIDERS.md).

## How it works

```text
Enve Library                          your provider                    the source
   | GET /search?query=Dune ------->  |                               |
   |                                  | -- its own API or pages ----> |
   |                                  | <---------------------------- |
   | <---- { "matches": [ ... ] } --- |                               |
```

Your provider answers three requests:

- `GET /provider/info`: who it is (name, a permanent key, version, icon, what it can do).
- `GET /search`: books matching a title, author or ISBN, best first.
- `GET /book/{id}`: one book by the id your provider gave it earlier. Optional, but recommended.

Enve Library caches answers, merges them with its other sources through field rules, stores your ids
on the books it matches, and shows your icon and colour wherever your results appear.

## Before you start

- **Check the source's terms.** You are responsible for how your provider uses its source. Prefer an
  official API over scraping pages: APIs change less often, and many sites forbid scraping.
- **Choose the key now, and never change it.** The key (such as `mangabaka`) is how Enve Library files
  every id and rating your provider gives it. A provider that changes its key is a new provider to
  Enve Library, and users have to add it again.
- Choose a language that can serve HTTP and return JSON. Use the [reference](#reference) for response shapes.

## Quick start

1. Give the provider a stable key and expose its name, version and capabilities at `GET /provider/info`.
2. Implement `GET /search` and return results in order of relevance. Respect the requested limit. Return an error when the source is unavailable, since the library may cache an empty result.
3. Implement `GET /book/{id}` for individual records. Use the same ID that search returns.
4. Start the provider locally and check the responses.

   ```sh
   curl -f http://localhost:8080/provider/info
   curl -f 'http://localhost:8080/search?query=earthsea'
   ```

5. Add the endpoint under **Settings > Metadata > Providers > External providers**. For a private server, enable **Allow private address**. Choose **Test** and check a known title.

## Recommendations

**Identity**

- Serve `/provider/info` with a `name`, a `key` and a `version`.
- Bump `version` whenever your answers change shape: new fields, different mapping, a fixed bug.
  Enve Library keeps cached answers per version, so an unchanged version keeps serving old ones.
- Give it an icon (`avatarUrl`) and a `color`, so your results are recognisable at a glance.

**Answers**

- Put the best match first, and return a handful rather than everything: Enve Library uses at most 50,
  and a person picks from the first few.
- Leave out what is not a book on a shelf: reviews, articles, interviews, collections pages.
- Support `GET /book/{id}` and declare `lookup: true` when your source has stable ids. Refreshing a
  book by id is faster and more accurate than searching for it again.
- Declare what you can fill with `supportedFields` and `mediaTypes`, so Enve Library only asks you for
  what you have.
- Give each record its own `mediaType` when your source has more than one: a light novel is
  `book`, its manga `comic`. When titles are otherwise alike, Enve Library prefers the record that
  matches the medium of the book being matched, so a novel's EPUB gets the novel.

**Data**

- Plain-text descriptions: strip HTML, Markdown and site markup, and keep paragraphs.
- Write people's names the way the book does. Give years as four digits, ISBNs without hyphens,
  ratings on a 0-5 scale.
- Return the largest cover your source has, with `coverWidth` and `coverHeight` when you know them.
- Fill only what you know. A missing field is better than a guessed one.

**Failures and limits**

- Answer `429` with `Retry-After` when your source throttles you. Enve Library backs off.
- Answer `502` or `503` when your source fails. Enve Library may then answer from its cache.
- Answer `"partial": true` when some matches could not be fetched, so the answer is not cached as
  complete.
- Pace your calls to the source inside the provider, whatever Enve Library asks for: several Enve Library
  servers, or other apps, may share one provider. Declare a `rateLimit` too, so Enve Library does not
  queue more than you can serve.
- Identify yourself to the source with a `User-Agent` such as `my-provider/1.2.0`.

**Safety and privacy**

- Keep it stateless and read-only. It needs no database and no volume.
- Run as a non-root user in a minimal image (`scratch` or distroless).
- Support an `AUTH_TOKEN` for anyone who exposes it beyond their own network.
- Log failures, not the titles people look up.
- Say in your README which details you send to your source. Enve Library sends you the title, author
  and ISBN of each book it asks about.

## Test it

- **Unit tests with real answers.** Save a few real responses from your source into `testdata/`,
  trimmed to the fields you read, and test your mapping against them. Tests then run offline and
  keep passing when the source is down. Both published providers do this.
- Check the endpoints, result limits, status codes, icon and color against the [reference](#reference).
- **Test** in the provider settings runs a search and shows what came back.

## Package it

Build a container with a non-root user and expose the provider port.

```bash
docker build -t my-provider .
```

```bash
docker run --rm -p 8080:8080 my-provider
```

Build for both `linux/amd64` and `linux/arm64`: many people run Enve Library on a Raspberry Pi or another
ARM machine.

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t ghcr.io/your-name/my-provider:0.1.0 --push .
```

## Publish it

GitHub Container Registry (GHCR) is free for public images and sits next to your code.

1. **Push your code to GitHub.**
2. **Add a release workflow** as `.github/workflows/publish.yml`. Pushing a tag such as `v0.1.0` then
   builds both architectures and publishes the image:

   ```yaml
   name: Publish
   on:
     push:
       tags: ["v*"]
   permissions:
     contents: read
     packages: write
   jobs:
     publish:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - uses: docker/setup-qemu-action@v3
         - uses: docker/setup-buildx-action@v3
         - uses: docker/login-action@v3
           with:
             registry: ghcr.io
             username: ${{ github.actor }}
             password: ${{ secrets.GITHUB_TOKEN }}
         - uses: docker/metadata-action@v5
           id: meta
           with:
             images: ghcr.io/${{ github.repository }}
             tags: |
               type=semver,pattern={{version}}
               type=semver,pattern={{major}}.{{minor}}
         - uses: docker/build-push-action@v6
           with:
             context: .
             platforms: linux/amd64,linux/arm64
             push: true
             tags: ${{ steps.meta.outputs.tags }}
             labels: ${{ steps.meta.outputs.labels }}
   ```

3. **Release:** bump `version` in `/provider/info`, then tag and push.

   ```bash
   git tag v0.1.0 && git push origin v0.1.0
   ```

4. **Make the image public.** GitHub creates new packages as private. Open the package from your
   profile's **Packages** tab, then **Package settings > Change visibility > Public**.

5. **Write the README people need:** what the provider covers, a Compose snippet with a pinned
   version, the address to enter in Enve Library, its environment variables, what it sends to its
   source, and any known gaps.

6. **Tell people about it** in a
   [Community Discussion](https://github.com/opisaac9001/Enve-Library/issues/new?template=discussion.yml).

### Versions

Use semantic versions and tag each image with its full version (`0.1.0`), its minor line (`0.1`)
and, if you like, `latest`. Tell users to pin a version, so an update never surprises them.

Once people use your provider:

- Keep its key forever.
- Keep answering for ids you issued before. Enve Library stores them on people's books and looks them
  up again on every refresh; an id that suddenly returns 404 tells Enve Library the book is gone.
- Bump `version` with every change to your answers.

## Reference

The contract builds on the
[book-metadata-provider](https://github.com/FlyinPancake/book-metadata-provider) specification. Every
field below except `name`, `providerId` and `title` is optional.

### `GET /provider/info`

```json
{
  "name": "MangaBaka",
  "key": "mangabaka",
  "version": "0.1.0",
  "avatarUrl": "https://mangabaka.org/images/maomao/180x180.png",
  "color": "#e30047",
  "mediaTypes": ["book", "comic"],
  "lookup": true,
  "searchParams": ["limit"],
  "supportedFields": [
    "title",
    "description",
    "cover",
    "authors",
    "seriesName",
    "seriesIndex"
  ],
  "bookUrlTemplate": "https://mangabaka.org/manga/{id}",
  "idMaxLength": 12,
  "rateLimit": { "maxConcurrency": 1, "minIntervalMs": 2000 },
  "coverShape": "portrait"
}
```

| Field                    | What it does                                                                                                                                                                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                   | Display name, up to 100 characters. Required                                                                                                                                                                                                                                  |
| `key`                    | Permanent identity: 2-32 lowercase letters, digits or hyphens, starting with a letter. Built-in names such as `goodreads` are taken. Defaults to a slug of `name`                                                                                                             |
| `version`                | Your release. Part of Enve Library's cache key                                                                                                                                                                                                                                |
| `avatarUrl`              | Your icon (see [Icon and colour](#icon-and-colour))                                                                                                                                                                                                                           |
| `color`                  | `#rrggbb` brand colour                                                                                                                                                                                                                                                        |
| `mediaTypes`             | Any of `book`, `audiobook`, `comic`. Defaults to `book` and `audiobook`                                                                                                                                                                                                       |
| `lookup`                 | `true` when you serve `GET /book/{id}`                                                                                                                                                                                                                                        |
| `searchParams`           | Optional search parameters you want: `isbn`, `limit`                                                                                                                                                                                                                          |
| `supportedFields`        | Field rules you can fill: `title`, `subtitle`, `description`, `cover`, `audioCover`, `authors`, `publisher`, `isbn`, `publishedYear`, `language`, `pageCount`, `communityRating`, `seriesName`, `seriesIndex`, `genres`, `narrators`, `duration`, `abridged`. Defaults to all |
| `bookUrlTemplate`        | A link to a book's page, with `{id}` in it, shown on the book                                                                                                                                                                                                                 |
| `idMaxLength`            | Longest id you issue, at most 512                                                                                                                                                                                                                                             |
| `rateLimit`              | `maxConcurrency` (1-4, default 2) and `minIntervalMs` (0-60000, default 0): how hard Enve Library may call you                                                                                                                                                                |
| `coverShape`             | `portrait` or `square`, when all your covers are one shape                                                                                                                                                                                                                    |
| `authenticationRequired` | `true` when your provider needs an `Authorization` header                                                                                                                                                                                                                     |

### `GET /search`

Enve Library sends `query` (the title), `author` and `mediaType` (`book` or `audiobook`), plus `isbn` and
`limit` if you listed them in `searchParams`. It only searches when it has a title or an ISBN.

Answer with your matches, best first:

```json
{
  "matches": [
    { "providerId": "1692", "title": "BERSERK", "authors": ["MIURA Kentaro"] }
  ]
}
```

### `GET /book/{id}`

The `id` is one of your `providerId` values, URL-encoded. Answer with one book in the same shape as
a match, or `404` when it does not exist.

### A book

| Field                                | Notes                                                              |
| ------------------------------------ | ------------------------------------------------------------------ |
| `providerId`                         | Your id for it, a string. Required; a match without one is dropped |
| `title`                              | Required                                                           |
| `mediaType`                          | `book`, `comic` or `audiobook`: what this record is                |
| `subtitle`                           |                                                                    |
| `authors`, `narrators`               | Lists of names                                                     |
| `description`                        | Plain text, up to 50,000 characters                                |
| `publisher`                          |                                                                    |
| `publishedYear`                      | `"1968"`                                                           |
| `publishedDate`                      | `"1968-11-01"`                                                     |
| `languageCode`                       | `"en"`                                                             |
| `isbn13`, `isbn10`                   | Or a single `isbn` of either length                                |
| `pages`                              | Page count                                                         |
| `duration`                           | Audiobook length in seconds                                        |
| `genres`                             | List of names                                                      |
| `series`                             | `[{ "series": "Earthsea Cycle", "sequence": "1" }]`                |
| `cover`, `coverWidth`, `coverHeight` | A public `http(s)` image URL, and its size in pixels               |
| `rating`, `ratingCount`              | Community rating on a 0-5 scale, and how many people rated         |
| `url`                                | The book's page on your source                                     |

### Status codes

| You answer                            | Enve Library                                              |
| ------------------------------------- | --------------------------------------------------------- |
| `200`                                 | Uses the answer. An empty `matches` list means none found |
| `404` from `/book/{id}`               | Treats the id as gone                                     |
| `429` with `Retry-After`              | Waits that long before asking again                       |
| `401`, `403`                          | Reports the authorization header as refused               |
| Anything else, a timeout, or bad JSON | Counts a failure, and may answer from its cache           |

Enve Library waits as long as the admin set for the provider: 10 seconds by default, between 2 and 30.
It reads at most 2 MB of an answer and the first 50 matches, and follows at most 3 redirects.

### Icon and colour

Enve Library downloads the image at `avatarUrl` when the provider is added, tested, or rechecked every
six hours, and serves its own copy, so readers' browsers never contact you. It keeps PNG, WebP, JPEG,
GIF and ICO images up to 256 KB, judged by the file's contents; SVG is never kept. A square image of
64 pixels or more looks best. `color` must be six hex digits, such as `#2c98cd`, or Enve Library ignores
it. Without an icon Enve Library shows your initials; without a colour, a neutral one.

## FAQ

**Do I need to change Enve Library?** No. An admin adds your provider by its address.

**Can one container serve several providers?** Yes. Serve each under its own path, such as
`http://pack:8080/goodreads/` and `http://pack:8080/audible/`, each with its own key, and add each
address separately.

**Can I see what Enve Library asked?** Log the request path and status, not the query: the query is
someone's reading.
