import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startServer } from "../src/homelab/server.mjs";
import { openDatabase } from "../src/homelab/sqlite.mjs";
import { bootstrapAdministrator } from "../src/homelab/setup.mjs";
import { createPasswordService } from "../src/homelab/passwords.mjs";

const passwords = createPasswordService({ cost: 12 });
const adminLogin = { name: "Operator", username: "operator", password: "operator test passphrase" };
const address = (server) => "http://127.0.0.1:" + server.address().port;
const stop = (server) => new Promise((resolve) => server.close(resolve));
const json = (res, data, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };

async function fixture(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => stop(server));
  return address(server);
}

async function lab(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), "book-club-connections-"));
  const database = join(directory, "club.sqlite");
  const DB = openDatabase(database);
  await bootstrapAdministrator(DB, passwords, adminLogin);
  DB.close();
  let server = await startServer({ port: 0, database, passwords, ...options });
  t.after(async () => { await stop(server); await rm(directory, { recursive: true, force: true }); });
  const request = (token) => async (path, method = "GET", body, expected = 200) => {
    const result = await fetch(address(server) + "/v1/" + path, { method,
      headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await result.json();
    assert.equal(result.status, expected, JSON.stringify(data));
    return data;
  };
  const login = await request()("sessions", "POST", adminLogin, 201);
  return { directory, database, request, admin: request(login.token), adminID: login.account.id,
    restart: async () => { await stop(server); server = await startServer({ port: 0, database, passwords, ...options }); },
    browser: () => address(server),
  };
}

const bookFeed = { metadata: { title: "Library" }, publications: [{ metadata: { title: "Sample Book", author: "A Reader", identifier: "book-1" }, links: [] }] };

test("administrators connect Grimmory live, credentials stay private, and connections survive restart", async (t) => {
  let requests = 0;
  const url = await fixture(t, (req, res) => {
    requests++;
    assert.equal(req.url, "/api/v1/opds/catalog?size=50");
    assert.equal(req.headers.authorization, "Basic " + Buffer.from("opds-user:private-fixture-password").toString("base64"));
    json(res, bookFeed);
  });
  const site = await lab(t, { registration: "open" });
  const reader = await site.request()("accounts", "POST", { name: "Reader" }, 201);
  const member = site.request(reader.token);
  await member("admin/connections", "GET", undefined, 403);
  await member("admin/connections/probe", "POST", { type: "grimmory", auth: "opds", url, username: "opds-user", password: "private-fixture-password" }, 403);
  assert.equal(requests, 0);
  const discovery = await site.admin("discovery");
  assert.ok(discovery.features.includes("catalog-connections"));
  const probe = await site.admin("admin/connections/probe", "POST", { type: "grimmory", auth: "opds", url, username: "opds-user", password: "private-fixture-password" });
  const saved = await site.admin("admin/connections", "POST", { probeID: probe.probeID, name: "Shared books", shareFiles: false }, 201);
  assert.equal(saved.managed, true);
  const { connections } = await site.admin("admin/connections");
  assert.equal(connections.length, 1);
  assert.equal(/password|authorization|private-fixture|opds-user/iu.test(JSON.stringify(connections)), false);
  assert.equal((await stat(site.database + ".connections.json")).mode & 0o777, 0o600);
  const { id: club } = await site.admin("clubs", "POST", { name: "Readers" }, 201);
  const page = await site.admin("clubs/" + club + "/catalog/" + saved.id);
  assert.equal(page.publications[0].title, "Sample Book");
  await site.restart();
  assert.equal((await site.admin("admin/connections")).connections[0].id, saved.id);
  await site.admin("admin/connections/" + saved.id + "/test", "POST");
  await site.admin("admin/connections/" + saved.id, "DELETE");
  assert.deepEqual((await site.admin("admin/connections")).connections, []);
  await site.restart();
  assert.deepEqual((await site.admin("admin/connections")).connections, []);
});

test("Audiobookshelf discovers book libraries and refreshes its saved session without storing the password", async (t) => {
  let refreshed = 0;
  let expired = false;
  const url = await fixture(t, async (req, res) => {
    if (req.url === "/login") {
      let body = ""; for await (const chunk of req) body += chunk;
      assert.equal(JSON.parse(body).password, "abs-fixture-password");
      assert.equal(req.headers["x-return-tokens"], "true");
      return json(res, { user: { accessToken: "fixture-access-1", refreshToken: "fixture-refresh-1" } });
    }
    if (req.url === "/auth/refresh") {
      assert.equal(req.headers["x-refresh-token"], "fixture-refresh-1");
      refreshed++;
      return json(res, { user: { accessToken: "fixture-access-2", refreshToken: "fixture-refresh-2" } });
    }
    if (req.url === "/api/libraries") assert.equal(req.method, "GET");
    if (req.url === "/api/libraries") return json(res, { libraries: [{ id: "books", name: "Books", mediaType: "book" }, { id: "podcasts", name: "Podcasts", mediaType: "podcast" }] });
    if (expired && req.headers.authorization === "Bearer fixture-access-1") return json(res, {}, 401);
    assert.match(req.url, /^\/api\/libraries\/books\/items\?/u);
    assert.equal(req.headers.authorization, "Bearer fixture-access-" + (expired ? "2" : "1"));
    json(res, { total: 0, results: [] });
  });
  const site = await lab(t);
  const probe = await site.admin("admin/connections/probe", "POST", { type: "audiobookshelf", url, username: "fixture-user", password: "abs-fixture-password" });
  assert.deepEqual(probe.libraries, [{ id: "books", name: "Books" }]);
  await site.admin("admin/connections", "POST", { probeID: probe.probeID, name: "Audio", shareFiles: false, libraryID: "podcasts" }, 400);
  const saved = await site.admin("admin/connections", "POST", { probeID: probe.probeID, name: "Audio", shareFiles: true, libraryID: "books" }, 201);
  assert.equal((await readFile(site.database + ".connections.json", "utf8")).includes("abs-fixture-password"), false);
  expired = true;
  await Promise.all([1, 2].map(() => site.admin("admin/connections/" + saved.id + "/test", "POST")));
  assert.equal(refreshed, 1);
  assert.match(await readFile(site.database + ".connections.json", "utf8"), /fixture-refresh-2/u);
  await site.restart();
  await site.admin("admin/connections/" + saved.id + "/test", "POST");
  assert.equal(refreshed, 1);
});

test("connection probes cannot be stolen, redirects cannot forward credentials, and upstream errors are redacted", async (t) => {
  let redirected = 0;
  const trap = await fixture(t, (req, res) => { redirected++; json(res, {}); });
  const redirect = await fixture(t, (req, res) => { res.writeHead(302, { Location: trap }); res.end(); });
  const url = await fixture(t, (req, res) => json(res, { libraries: [{ id: "books", name: "Books", mediaType: "book" }] }));
  const site = await lab(t);
  await site.admin("admin/connections/probe", "POST", { type: "audiobookshelf", url: redirect, username: "secret-user", password: "secret-pass" }, 502);
  assert.equal(redirected, 0);
  const bad = await site.admin("admin/connections/probe", "POST", { type: "grimmory", auth: "opds", url: "file:///etc/passwd", username: "a", password: "b" }, 400);
  assert.equal(JSON.stringify(bad).includes("/etc/passwd"), false);
  const probe = await site.admin("admin/connections/probe", "POST", { type: "audiobookshelf", url, token: "fixture-key" });
  const another = await site.request()("sessions", "POST", adminLogin, 201);
  await site.request(another.token)("admin/connections", "POST", { probeID: probe.probeID, name: "Books", libraryID: "books", shareFiles: false }, 409);
  const saved = await site.admin("admin/connections", "POST", { probeID: probe.probeID, name: "Books", libraryID: "books", shareFiles: false }, 201);
  const second = await site.admin("admin/connections/probe", "POST", { type: "audiobookshelf", url, token: "fixture-key-2" });
  const reconnected = await site.admin("admin/connections", "POST", { probeID: second.probeID, replaceID: saved.id, name: "Reconnected", libraryID: "books", shareFiles: false }, 201);
  assert.equal(reconnected.id, saved.id);
  assert.equal((await site.admin("admin/connections")).connections.length, 1);
});

test("an administrator disabled during a connection check cannot save its credentials", async (t) => {
  let release;
  let reached;
  const started = new Promise((resolve) => { reached = resolve; });
  const wait = new Promise((resolve) => { release = resolve; });
  const url = await fixture(t, async (req, res) => { reached(); await wait; json(res, bookFeed); });
  const site = await lab(t);
  const pending = site.admin("admin/connections/probe", "POST", { type: "grimmory", auth: "opds", url, username: "fixture", password: "fixture" }, 403);
  await started;
  const DB = openDatabase(site.database);
  DB.prepare("UPDATE accounts SET disabled_at = ? WHERE id = ?").bind(Date.now(), site.adminID).run();
  DB.close();
  release();
  await pending;
  await assert.rejects(readFile(site.database + ".connections.json"), { code: "ENOENT" });
});

test("browser connection changes require CSRF proof", async (t) => {
  const site = await lab(t);
  const result = await fetch(site.browser() + "/v1/browser/sessions", { method: "POST", headers: { Origin: site.browser(), "Content-Type": "application/json" }, body: JSON.stringify(adminLogin) });
  assert.equal(result.status, 201);
  const cookie = result.headers.get("set-cookie").split(";")[0];
  const denied = await fetch(site.browser() + "/v1/admin/connections/probe", { method: "POST", headers: { Cookie: cookie, Origin: site.browser(), "Content-Type": "application/json" }, body: "{}" });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, "csrf_required");
});

test("unlimited welcome invitations stay usable past 100 sign-ups and still honor club binding, expiry, and revocation", async (t) => {
  const site = await lab(t);
  const club = await site.admin("clubs", "POST", { name: "Welcome club" }, 201);
  const invite = await site.admin("clubs/" + club.id + "/invite", "POST");
  const welcome = await site.admin("admin/invitations", "POST", { clubCode: invite.code, maxUses: null }, 201);
  assert.equal(welcome.maxUses, null);
  const DB = openDatabase(site.database);
  DB.prepare("UPDATE signup_invitations SET used = 100 WHERE id = ?").bind(welcome.id).run();
  const signup = (name, extra = {}, expected = 201) => site.request()("accounts", "POST", { name, invitation: welcome.code, clubCode: invite.code, ...extra }, expected);
  await signup("Missing club", { clubCode: undefined }, 404);
  const people = await Promise.all(["One", "Two", "Three"].map((name) => signup(name)));
  for (const account of people) assert.equal(account.joinedClubID, club.id);
  const entry = (await site.admin("admin")).invitations.find(({ id }) => id === welcome.id);
  assert.equal(entry.maxUses, null);
  assert.equal(entry.used, 103);
  assert.equal((await site.admin("admin/diagnostics")).counts.activeInvitations, 1);
  DB.prepare("UPDATE signup_invitations SET expires_at = ? WHERE id = ?").bind(Date.now() - 1, welcome.id).run();
  await signup("Expired", {}, 404);
  DB.prepare("UPDATE signup_invitations SET expires_at = ? WHERE id = ?").bind(Date.now() + 60_000, welcome.id).run();
  DB.close();
  await site.admin("admin/invitations/" + welcome.id, "DELETE");
  await signup("Revoked", {}, 404);
  for (const maxUses of [0, -1, 101, "unlimited", true]) await site.admin("admin/invitations", "POST", { maxUses }, 400);
  assert.equal((await site.admin("admin/invitations", "POST", {}, 201)).maxUses, 1);
});

test("normal Grimmory sign-in selects a library, renews tokens, and rechecks file access", async (t) => {
  let refreshed = 0;
  let expired = false;
  let moved = false;
  const url = await fixture(t, async (req, res) => {
    if (req.url === "/api/v1/auth/login") {
      let body = ""; for await (const chunk of req) body += chunk;
      assert.deepEqual(JSON.parse(body), { username: "reader", password: "grimmory-fixture-password" });
      return json(res, { accessToken: "grimmory-access-1", refreshToken: "grimmory-refresh-1" });
    }
    if (req.url === "/api/v1/auth/refresh") {
      let body = ""; for await (const chunk of req) body += chunk;
      assert.deepEqual(JSON.parse(body), { refreshToken: "grimmory-refresh-1" });
      refreshed++;
      return json(res, { accessToken: "grimmory-access-2", refreshToken: "grimmory-refresh-2" });
    }
    if (expired && req.headers.authorization === "Bearer grimmory-access-1") return json(res, {}, 401);
    assert.equal(req.headers.authorization, "Bearer grimmory-access-" + (expired ? "2" : "1"));
    if (req.url === "/api/v1/libraries") assert.equal(req.method, "GET");
    if (req.url === "/api/v1/libraries") return json(res, [{ id: 7, name: "Reading" }]);
    if (req.url === "/api/v1/books/42") return json(res, { libraryId: moved ? 8 : 7, primaryFile: { fileName: "sample.epub", folderBased: false } });
    if (req.url === "/api/v1/books/42/download") { res.writeHead(200, { "Content-Type": "application/epub+zip" }); return res.end("fixture"); }
    const query = new URL(req.url, url);
    assert.equal(query.pathname, "/api/v1/app/books");
    assert.equal(query.searchParams.get("libraryId"), "7");
    assert.equal(query.searchParams.get("size"), "50");
    if (query.searchParams.get("page") === "1") return json(res, { content: [], hasNext: false });
    json(res, { content: [{ id: 42, libraryId: 7, title: "A Test Book", authors: ["A Reader"], primaryFileType: "EPUB", primaryFileName: "sample.epub" },
      { id: 43, libraryId: 8, title: "Other Library" }], hasNext: true });
  });
  const catalogs = new Map();
  const site = await lab(t, { catalogs });
  const probe = await site.admin("admin/connections/probe", "POST", { type: "grimmory", url, username: "reader", password: "grimmory-fixture-password" });
  assert.deepEqual(probe.libraries, [{ id: "7", name: "Reading" }]);
  const saved = await site.admin("admin/connections", "POST", { probeID: probe.probeID, name: "Reading", shareFiles: true, libraryID: "7" }, 201);
  assert.equal(saved.auth, "password");
  assert.equal(saved.libraryID, "7");
  const catalog = catalogs.get(saved.id);
  expired = true;
  const [page] = await Promise.all([catalog.browse("Test"), catalog.browse("Test")]);
  assert.equal(refreshed, 1);
  assert.equal(page.publications.length, 1);
  assert.deepEqual(page.publications[0].shareableFormats, ["ebook"]);
  assert.deepEqual((await catalog.browse("Test", page.nextCursor)).publications, []);
  const selection = catalog.acquire(page.publications[0].id, "ebook");
  const { sources } = await selection.files();
  assert.equal(await (await sources[0].open(AbortSignal.timeout(1000))).text(), "fixture");
  moved = true;
  await assert.rejects(selection.files(), { status: 404 });
  const privateData = await readFile(site.database + ".connections.json", "utf8");
  assert.equal(privateData.includes("grimmory-fixture-password"), false);
  assert.match(privateData, /grimmory-refresh-2/u);
});

test("OPDS connects anonymously or with Basic authentication using the full feed URL", async (t) => {
  const url = await fixture(t, (req, res) => {
    assert.equal(req.url, "/catalog.xml?language=en");
    if (req.headers.authorization) assert.equal(req.headers.authorization, "Basic " + Buffer.from("reader:fixture").toString("base64"));
    json(res, bookFeed);
  });
  const site = await lab(t);
  for (const credentials of [{}, { username: "reader", password: "fixture" }]) {
    const probe = await site.admin("admin/connections/probe", "POST", { type: "opds", url: url + "/catalog.xml?language=en", ...credentials });
    const saved = await site.admin("admin/connections", "POST", { probeID: probe.probeID, name: "OPDS", shareFiles: false }, 201);
    await site.admin("admin/connections/" + saved.id + "/test", "POST");
  }
  await site.restart();
  for (const connection of (await site.admin("admin/connections")).connections) await site.admin("admin/connections/" + connection.id + "/test", "POST");
});
