import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HTTPError } from "../src/http.mjs";
import { startServer } from "../src/homelab/server.mjs";
import { createPasswordService } from "../src/homelab/passwords.mjs";
import { bootstrapAdministrator } from "../src/homelab/setup.mjs";
import { openDatabase } from "../src/homelab/sqlite.mjs";
import { createCatalogs } from "../src/homelab/catalogs.mjs";
import { createMediaStore } from "../src/homelab/media.mjs";

const origin = (server) => "http://127.0.0.1:" + server.address().port;
const close = (server) => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
const passwords = createPasswordService({ cost: 12 });
const operator = { name: "Operator", username: "operator", password: "an operator passphrase" };
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

function client(server, token) {
  return async (path, method = "GET", body, expected = 200) => {
    const response = await fetch(origin(server) + "/v1/" + path, {
      method,
      headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await response.json();
    assert.equal(response.status, expected, method + " " + path + " " + JSON.stringify(json));
    return json;
  };
}

function gate() {
  let started;
  let release;
  const value = { started: new Promise((resolve) => { started = resolve; }), done: new Promise((resolve) => { release = resolve; }) };
  return { ...value, start: started, release };
}

test("a failed club copy can be retried only with the same live selection, by a current manager", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "book-club-retry-"));
  let mode = "ok";
  let edition = "first edition";
  let downloads = 0;
  let hold;
  const feed = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>urn:fixture:persuasion</id><title>Persuasion</title>' +
    '<link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="/files/persuasion.epub"/></entry></feed>';
  const upstream = createServer(async (request, response) => {
    const url = new URL(request.url, "http://provider.invalid");
    if (url.pathname === "/opds") return response.writeHead(200, { "Content-Type": "application/atom+xml" }).end(feed);
    if (url.pathname === "/files/persuasion.epub") {
      downloads++;
      const current = hold;
      if (current) {
        current.start();
        await current.done;
      }
      if (mode === "fail") return response.writeHead(503).end();
      return response.writeHead(200, { "Content-Type": "application/epub+zip" }).end(edition);
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const entry = { id: "shelf", name: "Fixture shelf", type: "opds", url: origin(upstream) + "/opds", shareFiles: true };
  const catalogs = createCatalogs([entry], {});

  const database = join(directory, "club.sqlite");
  const setup = openDatabase(database);
  await bootstrapAdministrator(setup, passwords, operator);
  setup.close();
  const server = await startServer({ port: 0, database, passwords, registration: "open", catalogs });
  t.after(async () => {
    hold?.release();
    if (server.listening) await close(server);
    await close(upstream);
    await rm(directory, { recursive: true, force: true });
  });
  const signIn = async (credentials) => {
    const result = await client(server)("sessions", "POST", credentials, 201);
    return { id: result.account.id, token: result.token, request: client(server, result.token) };
  };
  const account = async (name) => {
    const created = await client(server)("accounts", "POST", { name, username: name.toLowerCase(), password: name + " has a passphrase" }, 201);
    return { id: created.account.id, token: created.token, request: client(server, created.token) };
  };
  const admin = await signIn(operator);
  const host = await account("Host");
  await admin.request("admin/accounts/" + host.id, "PATCH", { role: "host", canHost: true });
  const otherHost = await account("Other");
  await admin.request("admin/accounts/" + otherHost.id, "PATCH", { role: "host", canHost: true });
  const member = await account("Member");
  const clubOf = async (name) => {
    const { id } = await host.request("clubs", "POST", { name, read: { title: name + " Book", checkpoints: [{ label: "Part 1" }] } }, 201);
    const read = (await host.request("clubs/" + id)).reads[0].id;
    return { path: "clubs/" + id, copy: "clubs/" + id + "/reads/" + read + "/copy" };
  };
  const club = await clubOf("Readers");
  const spare = await clubOf("Spare");
  await member.request("clubs/join", "POST", { code: (await host.request(club.path + "/invite", "POST")).code });
  await admin.request("admin/catalogs/shelf/grants/" + host.id, "PUT");

  const finished = async (path) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      const status = await host.request(path);
      if (!status.importing) return status;
      await settle();
    }
    assert.fail("The import did not finish.");
  };
  const choose = async (target = club) => ({ sourceID: "shelf", format: "ebook",
    publicationID: (await host.request(target.path + "/catalog/shelf")).publications[0].id });
  const fileText = async (copy) => {
    const result = await fetch(origin(server) + "/v1/" + club.copy + "/" + copy.id + "/files/0", { headers: { Authorization: "Bearer " + member.token } });
    return result.status === 200 ? result.text() : result.status;
  };
  const leaks = (value) => [origin(upstream), "127.0.0.1", "/files/", "urn:fixture", "/opds"].filter((secret) => JSON.stringify(value).includes(secret));

  // Synchronous start failures are reported truthfully and leave nothing to retry.
  const expired = await host.request(club.copy, "POST", { sourceID: "shelf", format: "ebook", publicationID: "0".repeat(64) }, 404);
  assert.equal(expired.code, "selection_expired");
  assert.match(expired.error, /Browse the catalog again/u);
  assert.deepEqual(await host.request(club.copy), { copy: null, importing: false, error: null, retry: null });
  assert.equal((await host.request(club.copy + "/retry", "POST", undefined, 410)).code, "retry_unavailable");

  const selection = await choose();
  assert.deepEqual(await host.request(club.copy, "POST", selection, 202), { importing: true });
  const original = (await finished(club.copy)).copy;
  assert.equal(await fileText(original), "first edition");

  // A failed replacement keeps the published copy and offers a manager-only retry without provider details.
  mode = "fail";
  await host.request(club.copy, "POST", await choose(), 202);
  const failed = await finished(club.copy);
  assert.match(failed.error, /provider could not deliver/u);
  assert.equal(failed.copy.id, original.id, "the earlier copy stays published");
  assert.equal(await fileText(original), "first edition");
  assert.deepEqual(failed.retry, { sourceID: "shelf", sourceName: "Fixture shelf" });
  assert.deepEqual(leaks(failed), []);
  const memberView = await member.request(club.copy);
  assert.equal(memberView.error, null);
  assert.equal(memberView.retry, null, "members never see retry context");
  assert.deepEqual(leaks(memberView), []);
  assert.equal((await member.request(club.copy + "/retry", "POST", undefined, 403)).code, "host_required");
  await otherHost.request(club.copy + "/retry", "POST", undefined, 404);

  // Busy: neither the retry nor a fresh start runs, and the retry context survives for later.
  hold = gate();
  await host.request(spare.copy, "POST", await choose(spare), 202);
  await hold.started;
  assert.equal((await host.request(club.copy + "/retry", "POST", undefined, 409)).code, "copy_busy");
  assert.equal((await host.request(club.copy, "POST", await choose(), 409)).code, "copy_busy");
  assert.deepEqual((await host.request(club.copy)).retry, { sourceID: "shelf", sourceName: "Fixture shelf" });
  mode = "ok";
  const holding = hold;
  hold = undefined;
  holding.release();
  await finished(spare.copy);

  // The retry fetches the same selection again and atomically replaces the copy.
  edition = "second edition";
  const before = downloads;
  assert.deepEqual(await host.request(club.copy + "/retry", "POST", undefined, 202), { importing: true });
  const recovered = await finished(club.copy);
  assert.equal(downloads, before + 1);
  assert.notEqual(recovered.copy.id, original.id);
  assert.deepEqual([recovered.error, recovered.retry], [null, null]);
  assert.equal(await fileText(recovered.copy), "second edition");
  assert.equal(await fileText(original), 404);
  assert.equal((await host.request(club.copy + "/retry", "POST", undefined, 410)).code, "retry_unavailable", "success clears the context");

  // A revoked grant hides and refuses the retry; restoring the grant to the same catalog instance restores it.
  mode = "fail";
  await host.request(club.copy, "POST", await choose(), 202);
  assert.ok((await finished(club.copy)).retry);
  await admin.request("admin/catalogs/shelf/grants/" + host.id, "DELETE");
  assert.equal((await host.request(club.copy)).retry, null);
  assert.equal((await host.request(club.copy + "/retry", "POST", undefined, 410)).code, "retry_unavailable");
  await admin.request("admin/catalogs/shelf/grants/" + host.id, "PUT");
  assert.deepEqual((await host.request(club.copy)).retry, { sourceID: "shelf", sourceName: "Fixture shelf" });
  await admin.request("admin/accounts/" + host.id, "PATCH", { canHost: false });
  assert.equal((await host.request(club.copy)).retry, null, "without the sharing permission there is no retry");
  assert.equal((await host.request(club.copy + "/retry", "POST", undefined, 403)).code, "hosting_not_allowed");
  await admin.request("admin/accounts/" + host.id, "PATCH", { canHost: true });
  assert.deepEqual((await host.request(club.copy)).retry, { sourceID: "shelf", sourceName: "Fixture shelf" });

  // Removing the copy clears the context.
  await host.request(club.copy, "DELETE");
  assert.equal((await host.request(club.copy)).retry, null);
  assert.equal((await host.request(club.copy + "/retry", "POST", undefined, 410)).code, "retry_unavailable");

  // A reconnected (replaced) catalog instance never runs the old selection, even with the same ID and grant.
  await host.request(club.copy, "POST", await choose(), 202);
  assert.ok((await finished(club.copy)).retry);
  catalogs.set("shelf", createCatalogs([entry], {}).get("shelf"));
  const stale = downloads;
  assert.equal((await host.request(club.copy)).retry, null);
  assert.equal((await host.request(club.copy + "/retry", "POST", undefined, 410)).code, "retry_unavailable");
  assert.equal(downloads, stale, "the stale source was not contacted");

  // A disconnected catalog likewise ends the retry, for administrators too.
  await host.request(club.copy, "POST", await choose(), 202);
  assert.ok((await finished(club.copy)).retry);
  catalogs.delete("shelf");
  assert.equal((await host.request(club.copy)).retry, null);
  assert.equal((await admin.request(club.copy)).retry, null);
  assert.equal((await admin.request(club.copy + "/retry", "POST", undefined, 410)).code, "retry_unavailable");
  assert.equal(downloads, stale + 1);
});

test("retry context is bounded in time, skipped for permanent failures and bound to its club and catalog", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "book-club-retry-store-"));
  const DB = openDatabase(join(directory, "club.sqlite"));
  let clock = 1_000_000;
  const media = createMediaStore(DB, join(directory, "media"), 1_048_576, { now: () => clock });
  t.after(async () => {
    await media.close();
    DB.close();
    await rm(directory, { recursive: true, force: true });
  });
  const source = { id: "shelf", name: "Fixture shelf" };
  const failing = (error, wait) => ({ title: "Persuasion", format: "ebook", async files() {
    await wait;
    throw error;
  } });
  const idle = async (read) => {
    for (let attempt = 0; attempt < 300 && media.status(read).importing; attempt++) await settle();
    assert.equal(media.status(read).importing, false);
  };

  media.start("read-a", "club", "owner", failing(new TypeError("fetch failed")), "shelf", source);
  await idle("read-a");
  assert.deepEqual(media.retryContext("read-a"), { club: "club", catalog: "shelf", source }, "the selection closure is never handed out");
  assert.equal(media.status("read-a").error, "The club copy import failed. Check the source and try again.");
  assert.throws(() => media.retry("read-a", "club", "owner", { ...source }), (error) => error.status === 410 && error.code === "retry_unavailable",
    "a different catalog instance is refused");
  assert.throws(() => media.retry("read-a", "other-club", "owner", source), (error) => error.code === "retry_unavailable");

  const blocker = gate();
  media.start("read-b", "club", "owner", failing(new HTTPError(422, "This edition has no supported files."), blocker.done), "shelf", source);
  assert.throws(() => media.retry("read-a", "club", "owner", source), (error) => error.status === 409 && error.code === "copy_busy");
  assert.ok(media.retryContext("read-a"), "a busy retry keeps the context");
  blocker.release();
  await idle("read-b");
  assert.equal(media.retryContext("read-b"), null, "permanent failures offer no retry");
  assert.equal(media.status("read-b").error, "This edition has no supported files.");

  clock += 1_800_000;
  assert.equal(media.retryContext("read-a"), null, "the retry window ends");
  assert.throws(() => media.retry("read-a", "club", "owner", source), (error) => error.status === 410);
  assert.ok(media.status("read-a").error, "the failure message remains after the context expires");

  // Retries never extend past the ceiling counted from the original acceptance.
  const accepted = clock;
  const slow = gate();
  media.start("read-c", "club", "owner", failing(new TypeError("fetch failed"), slow.done), "shelf", source);
  clock = accepted + 21_600_000 - 60_000;
  slow.release();
  await idle("read-c");
  assert.ok(media.retryContext("read-c"));
  clock = accepted + 21_600_000;
  assert.equal(media.retryContext("read-c"), null);

  // A started retry clears the old context; its own failure keeps the original acceptance time.
  clock = 50_000_000;
  let wait;
  const flaky = { title: "Persuasion", format: "ebook", async files() {
    await wait;
    throw new TypeError("fetch failed");
  } };
  media.start("read-d", "club", "owner", flaky, "shelf", source);
  await idle("read-d");
  clock += 1_000_000;
  const again = gate();
  wait = again.done;
  media.retry("read-d", "club", "next-owner", source);
  assert.equal(media.retryContext("read-d"), null, "a started retry clears the context");
  clock = 50_000_000 + 21_600_000 - 60_000;
  again.release();
  await idle("read-d");
  assert.ok(media.retryContext("read-d"));
  clock = 50_000_000 + 21_600_000;
  assert.equal(media.retryContext("read-d"), null, "the ceiling is counted from the first acceptance, not the retry");
  media.discardRetry("read-d");

  media.start("read-e", "club", "owner", failing(new TypeError("fetch failed")), "shelf");
  await idle("read-e");
  assert.equal(media.retryContext("read-e"), null, "attempts started without a catalog instance are not retryable");
});
