import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startServer } from "../src/homelab/server.mjs";
import { createPasswordService } from "../src/homelab/passwords.mjs";
import { bootstrapAdministrator } from "../src/homelab/setup.mjs";
import { openDatabase } from "../src/homelab/sqlite.mjs";

const passwords = createPasswordService({ cost: 12 });
const operator = { name: "Operator", username: "operator", password: "an operator passphrase" };
const origin = (server) => "http://127.0.0.1:" + server.address().port;
const close = (server) => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
// Fixed post IDs make the order of posts that share a timestamp predictable.
const postID = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");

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

async function lab(t) {
  const directory = await mkdtemp(join(tmpdir(), "book-club-catchup-"));
  const database = join(directory, "club.sqlite");
  const setup = openDatabase(database);
  await bootstrapAdministrator(setup, passwords, operator);
  setup.close();
  const server = await startServer({ port: 0, database, passwords, registration: "open" });
  const db = openDatabase(database);
  t.after(async () => {
    db.close();
    if (server.listening) await close(server);
    await rm(directory, { recursive: true, force: true });
  });
  const signedIn = (result) => ({ ...result, id: result.account.id, request: client(server, result.token) });
  const admin = signedIn(await client(server)("sessions", "POST", operator, 201));
  const member = async (name) => signedIn(await client(server)("accounts", "POST", { name }, 201));
  const host = async (name) => {
    const account = await member(name);
    await admin.request("admin/accounts/" + account.id, "PATCH", { role: "host" });
    return account;
  };
  return { db, admin, member, host };
}

test("discussion catch-up pages past 40 posts, links single posts and keeps a private monotonic cursor", async (t) => {
  const { db, admin, member, host: makeHost } = await lab(t);
  const host = await makeHost("Fictional Host");
  const [guest, other, outsider] = await Promise.all([member("Fictional Guest"), member("Fictional Second"), member("Fictional Outsider")]);
  const { id: clubID } = await host.request("clubs", "POST", {
    name: "Lighthouse Readers", read: { title: "The Lighthouse Keeper", checkpoints: [{ label: "Part 1" }] },
  }, 201);
  const club = "clubs/" + clubID;
  const readID = (await host.request(club)).reads[0].id;
  const read = club + "/reads/" + readID;
  const checkpointID = (await host.request(read)).checkpoints[0].id;
  const { code } = await host.request(club + "/invite", "POST");
  await guest.request("clubs/join", "POST", { code });
  await other.request("clubs/join", "POST", { code });
  const general = read + "/threads/general";
  const chapter = read + "/threads/" + checkpointID;
  const seen = (thread, id, expected = 200) => guest.request(thread + "/seen", "PUT", { postID: id }, expected);
  const catchUp = async (account, thread = general) => (await account.request(thread)).catchUp;

  // 45 older posts by the host, then a reply from the guest to the oldest one: 46 posts, more than one page.
  const base = Date.now() - 10_000_000;
  const insert = (id, author, checkpoint, createdAt, parent = null) => db.prepare(`INSERT INTO posts
    (id, read_id, checkpoint_id, author_id, parent_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, readID, checkpoint, author, parent, "Fictional post " + id.slice(-3), createdAt).run();
  for (let n = 0; n < 45; n++) insert(postID(n), host.id, null, base + n * 10);
  const { id: replyID } = await guest.request(general, "POST", { body: "A late reply", parentID: postID(0) }, 201);

  // Paging: the newest 40, then the remaining 6, with no overlap and a fresh cursor chain.
  const first = await guest.request(general);
  assert.equal(first.posts.length, 40);
  assert.equal(first.posts[0].id, replyID);
  assert.equal(first.before, `${base + 60}.${postID(6)}`);
  const second = await guest.request(general + "?before=" + encodeURIComponent(first.before));
  assert.deepEqual(second.posts.map(({ id }) => id), [5, 4, 3, 2, 1, 0].map(postID));
  assert.equal(second.before, null);
  assert.equal(new Set([...first.posts, ...second.posts].map(({ id }) => id)).size, 46);
  await guest.request(general + "?before=garbage", "GET", undefined, 400);
  await guest.request(general + "?focus=not-a-post", "GET", undefined, 400);

  // A linked post outside the newest page comes back separately; its reply is on the first page and points at it.
  const linked = await guest.request(general + "?focus=" + postID(0));
  assert.equal(linked.focusedPost.id, postID(0));
  assert.ok(!linked.posts.some(({ id }) => id === postID(0)));
  assert.equal(linked.posts.find(({ id }) => id === replyID).parentID, postID(0));
  assert.equal((await guest.request(chapter + "?focus=" + postID(0))).focusedPost, null);
  await outsider.request(general + "?focus=" + postID(0), "GET", undefined, 404);

  // With no cursor, the first unread is the oldest post by someone else, beyond the newest 40; own posts never count.
  assert.deepEqual(await catchUp(guest), { seenAt: null, seenPostID: null, firstUnreadPostID: postID(0) });
  assert.equal((await catchUp(host)).firstUnreadPostID, replyID);
  assert.equal((await guest.request(general + "?before=" + encodeURIComponent(first.before))).catchUp.firstUnreadPostID, postID(0));

  // Marking advances to an exact post, never backwards, and never past what the reader named.
  assert.deepEqual(await seen(general, postID(10)), { seenAt: base + 100, seenPostID: postID(10) });
  assert.equal((await catchUp(guest)).firstUnreadPostID, postID(11));
  assert.deepEqual(await seen(general, postID(5)), { seenAt: base + 100, seenPostID: postID(10) });
  assert.deepEqual(await seen(general, postID(10)), { seenAt: base + 100, seenPostID: postID(10) });
  assert.equal((await catchUp(guest)).firstUnreadPostID, postID(11));

  // Cursors are private: the other member and the host are unaffected, and an observing administrator gets no marker.
  assert.equal((await catchUp(other)).firstUnreadPostID, postID(0));
  assert.equal((await catchUp(host)).firstUnreadPostID, replyID);
  const observed = await admin.request(general);
  assert.equal(observed.posts.length, 40);
  assert.ok(!("catchUp" in observed));
  assert.equal((await admin.request(general + "/seen", "PUT", { postID: postID(1) }, 403)).code, "membership_required");
  await outsider.request(general + "/seen", "PUT", { postID: postID(1) }, 404);
  assert.deepEqual(db.prepare("SELECT account_id AS accountID, seen_post_id AS postID FROM discussion_cursors").bind().all().results.map((row) => ({ ...row })),
    [{ accountID: guest.id, postID: postID(10) }]);

  // Catching up at the newest loaded post leaves anything posted afterwards unread.
  const loaded = (await guest.request(general)).posts[0].id;
  await new Promise((resolve) => setTimeout(resolve, 5));
  const { id: freshID } = await other.request(general, "POST", { body: "Posted while the guest was reading" }, 201);
  await seen(general, loaded);
  assert.equal((await catchUp(guest)).firstUnreadPostID, freshID);

  // Blocks hide posts from unread and from the cursor; IDs from another thread, another read or nowhere are refused.
  await guest.request("blocks/" + other.id, "PUT");
  assert.equal((await catchUp(guest)).firstUnreadPostID, null);
  await seen(general, freshID, 404);
  await guest.request("blocks/" + other.id, "DELETE");
  assert.equal((await catchUp(guest)).firstUnreadPostID, freshID);
  const tie = base + 5000;
  for (const [n, createdAt] of [[900, tie - 1], [901, tie], [902, tie], [903, tie], [904, tie + 1]]) insert(postID(n), host.id, checkpointID, createdAt);
  await seen(general, postID(902), 404);
  await seen(chapter, postID(20), 404);
  await seen(general, crypto.randomUUID(), 404);
  await seen(read + "/threads/" + crypto.randomUUID(), postID(20), 404);
  await seen(general, "not-a-post", 400);
  await guest.request(general + "/seen", "PUT", { postID: 7 }, 400);
  assert.equal((await catchUp(guest)).seenPostID, loaded);

  // Posts sharing a timestamp are ordered by ID, so a cursor between them splits the tie exactly.
  assert.equal((await catchUp(guest, chapter)).firstUnreadPostID, postID(900));
  assert.deepEqual(await seen(chapter, postID(902)), { seenAt: tie, seenPostID: postID(902) });
  assert.equal((await catchUp(guest, chapter)).firstUnreadPostID, postID(903));
  assert.deepEqual(await seen(chapter, postID(901)), { seenAt: tie, seenPostID: postID(902) });
  await seen(chapter, postID(903));
  assert.equal((await catchUp(guest, chapter)).firstUnreadPostID, postID(904));
  assert.equal((await catchUp(guest)).seenPostID, loaded);
  assert.throws(() => db.prepare(`INSERT INTO discussion_cursors (read_id, account_id, thread_id, checkpoint_id, seen_at, seen_post_id, updated_at)
    VALUES (?, ?, 'general', ?, 0, ?, 0)`).bind(readID, other.id, checkpointID, postID(1)).run(), /CHECK/u);

  // An archived reading can still be caught up on; leaving the club ends access; deleting the club removes every cursor.
  await host.request(club + "/reads", "POST", { title: "A Later Book", checkpoints: [] }, 201);
  await seen(chapter, postID(904));
  assert.equal((await catchUp(guest, chapter)).firstUnreadPostID, null);
  await guest.request(club + "/leave", "POST");
  await guest.request(general, "GET", undefined, 404);
  await seen(general, freshID, 404);
  await host.request(club, "DELETE");
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM discussion_cursors").bind().first().count, 0);
});
