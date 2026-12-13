import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createCatalogs } from "../src/homelab/catalogs.mjs";
import { startLab, origin } from "./fixtures/reader-lab.mjs";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9WQAAAAASUVORK5CYII=", "base64");
const feed = (image) => ({ publications: [{ metadata: { identifier: "one", title: "The Lantern Road" }, images: [{ href: image }] }] });
const json = (res, value) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));

async function fixture(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return origin(server);
}

test("catalog covers keep provider credentials private and reject unsafe images and redirects", async (t) => {
  let image = "/cover";
  const url = await fixture(t, (req, res) => {
    assert.equal(req.headers.authorization, "Bearer fixture-secret");
    if (req.url === "/feed") return json(res, feed(image));
    if (req.url === "/cover") return res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(png);
    if (req.url === "/svg") return res.writeHead(200, { "Content-Type": "image/svg+xml" }).end('<svg onload="alert(1)"/>');
    if (req.url === "/large") return res.writeHead(200).end(Buffer.alloc(2_097_153));
    if (req.url === "/redirect") return res.writeHead(302, { Location: "https://example.invalid/secret" }).end();
    res.writeHead(404).end();
  });
  const catalog = createCatalogs([{ id: "books", name: "Books", type: "opds", url: url + "/feed", tokenEnv: "TOKEN" }], { TOKEN: "fixture-secret" }).get("books");
  const { publications } = await catalog.browse("");
  assert.equal(publications[0].coverAvailable, true);
  assert.equal(/fixture-secret|\/cover|127\.0\.0\.1/u.test(JSON.stringify(publications)), false);
  const cover = await catalog.cover(publications[0].id);
  assert.equal(cover.headers.get("Content-Type"), "image/png");
  assert.equal(cover.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(Buffer.from(await cover.arrayBuffer()), png);
  await assert.rejects(() => Promise.resolve().then(() => catalog.cover("unknown")), { status: 404 });
  for (const path of ["/svg", "/large", "/redirect"]) {
    image = path;
    await catalog.browse("");
    await assert.rejects(() => catalog.cover(publications[0].id), { status: 404 });
  }
  image = "https://example.invalid/cover.png";
  assert.equal((await catalog.browse("")).publications[0].coverAvailable, undefined);
});

test("native providers and Atom feeds expose covers independently of file sharing", async (t) => {
  const paths = [];
  const url = await fixture(t, (req, res) => {
    paths.push(req.url);
    if (req.url.startsWith("/api/v1/app/books")) return json(res, { content: [{ id: 7, libraryId: 1, title: "A Book", primaryFileName: "book.epub" }], hasNext: false });
    if (req.url.startsWith("/api/libraries/audio/items")) return json(res, { total: 1, results: [{ id: "book-7", mediaType: "book", media: { coverPath: "/private/cover.jpg", metadata: { title: "A Book" } } }] });
    if (req.url === "/atom") return res.writeHead(200, { "Content-Type": "application/atom+xml" }).end('<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>one</id><title>A Book</title><link rel="http://opds-spec.org/acquisition" href="/book.epub" type="application/epub+zip"/><link rel="http://opds-spec.org/image/thumbnail" href="/thumbnail"/></entry></feed>');
    res.writeHead(200, { "Content-Type": "image/png" }).end(png);
  });
  const catalogs = createCatalogs([
    { id: "grimmory", name: "Grimmory", type: "grimmory", url, api: true, libraryId: "1", tokenEnv: "TOKEN" },
    { id: "audio", name: "Audio", type: "audiobookshelf", url, libraryId: "audio", tokenEnv: "TOKEN" },
    { id: "atom", name: "Atom", type: "opds", url: url + "/atom" },
  ], { TOKEN: "fixture-token" });
  for (const source of catalogs.values()) {
    const book = (await source.browse("")).publications[0];
    assert.equal(book.coverAvailable, true);
    assert.equal(book.shareableFormats, undefined);
    assert.equal((await source.cover(book.id)).status, 200);
  }
  assert.ok(paths.includes("/api/v1/media/book/7/thumbnail"));
  assert.ok(paths.includes("/api/items/book-7/cover"));
  assert.ok(paths.includes("/thumbnail"));
});

test("cover access requires a live host and library grant, including after an upstream request", async (t) => {
  let release;
  let entered;
  let pause = false;
  const url = await fixture(t, async (req, res) => {
    if (req.url === "/feed") return json(res, feed("/cover"));
    if (pause) { entered(); await new Promise((resolve) => { release = resolve; }); }
    res.writeHead(200, { "Content-Type": "image/png" }).end(png);
  });
  const catalogs = createCatalogs(["books", "audio"].map((id) => ({ id, name: id, type: "opds", url: url + "/feed" })));
  const lab = await startLab({ catalogs });
  t.after(() => lab.stop());
  const host = await lab.account("Host", { host: true });
  const reader = await lab.account("Reader");
  const { id } = await host.request("clubs", "POST", { name: "Readers" }, 201);
  await lab.join(reader, host, "clubs/" + id);
  const path = "clubs/" + id + "/catalog/books";
  const book = (await host.request(path)).publications[0];
  const coverURL = origin(lab.server) + "/v1/" + path + "/" + book.id + "/cover";
  const get = (token) => fetch(coverURL, { headers: token ? { Authorization: "Bearer " + token } : {} });
  assert.equal((await get()).status, 401);
  assert.equal((await get(reader.token)).status, 403);
  assert.equal((await get(host.token)).status, 200);
  pause = true;
  const waiting = new Promise((resolve) => { entered = resolve; });
  const pending = get(host.token);
  await waiting;
  await lab.admin.request("admin/catalogs/books/grants/" + host.id, "DELETE", undefined, 200);
  release();
  assert.equal((await pending).status, 404);
  assert.equal((await get(host.token)).status, 404);
  pause = false;
  await lab.admin.request("admin/catalogs/books/grants/" + host.id, "PUT", undefined, 200);
  await host.request("me/session", "DELETE", undefined, 200);
  assert.equal((await get(host.token)).status, 401);
});
