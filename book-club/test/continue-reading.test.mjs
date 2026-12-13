import assert from "node:assert/strict";
import test from "node:test";
import { continueReading } from "../public/continue-reading.mjs";
import { hash } from "../src/http.mjs";
import { openDatabase } from "../src/homelab/sqlite.mjs";
import { readerRoutes } from "../src/reader.mjs";
import { startLab } from "./fixtures/reader-lab.mjs";

const epubPlace = { kind: "epub", fraction: 0.25, locator: "epubcfi(/6/4!/4/2/10,/1:0,/1:42)" };
const pdfPlace = { kind: "pdf", fraction: 0.5, page: 3 };
const audioPlace = { kind: "audio", fraction: null, audioSeconds: 12.5 };

test("continue reading offers only the caller's newest place in an open read on the current copy", async (t) => {
  const lab = await startLab();
  t.after(lab.stop);
  const host = await lab.account("Host", { host: true });
  const [ada, ben] = await Promise.all([lab.account("Ada"), lab.account("Ben")]);
  const epub = await lab.clubWithCopy(host, "epub");
  const pdf = await lab.clubWithCopy(host, "pdf");
  const audio = await lab.clubWithCopy(host, "audio");
  for (const { club } of [epub, pdf, audio]) await lab.join(ada, host, club);
  await lab.join(ben, host, epub.club);
  const DB = openDatabase(lab.database);
  t.after(() => DB.close());
  const continuing = (account, expected = 200) => account.request("me/continue-reading", "GET", undefined, expected);
  const current = async (account) => (await continuing(account)).reading?.readID ?? null;
  const place = (account, { read, copy }, observedAt, fields) =>
    account.request(read + "/position", "PUT", { copyID: copy.id, fileIndex: 0, observedAt, ...fields }, 200);
  const insert = (target, observedAt) => DB.prepare(`INSERT INTO reader_positions (read_id, account_id, copy_id, file_index, kind, fraction, page, locator,
    audio_seconds, observed_at, updated_at) VALUES (?, ?, ?, 0, 'pdf', 0.5, 1, NULL, NULL, ?, ?)`).bind(target.readID, ada.id, target.copy.id, observedAt, observedAt).run();
  const direct = async (c) => (await readerRoutes({ method: "GET", path: ["me", "continue-reading"], now: Date.now(),
    first: (query, ...args) => DB.prepare(query).bind(...args).first(), ...c })).json();
  const base = Date.now() - 60_000;

  assert.deepEqual(await continuing(ada), { reading: null });
  await lab.anonymous("me/continue-reading", "GET", undefined, 401);
  await ada.request("me/continue-reading", "POST", {}, 404);
  await ada.request("me/continue-reading/x", "GET", undefined, 404);

  // The summary names the club, the read and how far along it is; nothing that locates the place or fetches the book.
  await place(ada, epub, base + 1, epubPlace);
  const first = await continuing(ada);
  assert.deepEqual(first, { reading: { clubID: epub.clubID, clubName: "The Lantern Road Readers", readID: epub.readID, title: "The Lantern Road",
    author: null, kind: "epub", fraction: 0.25, nextCheckpoint: { label: "Halfway", dueAt: null } } });
  assert.ok(!/epubcfi|locator|copy|fileIndex|page|audioSeconds|observedAt|\/v1\/|token/iu.test(JSON.stringify(first)), JSON.stringify(first));

  // Other people's places never show, whoever can see the club: a fellow member, the host, an administrator with a place of their own.
  await place(ben, epub, base + 50, { ...epubPlace, fraction: 0.9 });
  await lab.admin.request(epub.read + "/position", "PUT", { copyID: epub.copy.id, fileIndex: 0, observedAt: base + 60, ...epubPlace }, 200);
  assert.equal((await continuing(ada)).reading.fraction, 0.25);
  assert.equal((await continuing(ben)).reading.fraction, 0.9);
  assert.deepEqual(await continuing(host), { reading: null });
  assert.deepEqual(await continuing(lab.admin), { reading: null }, "an administrator's place in a club they never joined is not offered");

  // The newest observation wins; an audiobook of unknown length has no fraction; equal times break by read ID.
  await place(ada, audio, base + 3, audioPlace);
  assert.deepEqual((({ readID, kind, fraction }) => [readID, kind, fraction])((await continuing(ada)).reading), [audio.readID, "audio", null]);
  await place(ada, pdf, base + 3, pdfPlace);
  const [tie] = [audio.readID, pdf.readID].sort();
  for (let attempt = 0; attempt < 3; attempt++) assert.equal(await current(ada), tie);

  // The next checkpoint is the caller's first unchecked one; other members' completions do not move it.
  await place(ada, pdf, base + 4, pdfPlace);
  const { checkpoints } = await host.request(pdf.read, "GET", undefined, 200);
  const due = Date.now() + 86_400_000;
  await host.request(pdf.read + "/checkpoints/" + checkpoints[1].id, "PATCH", { label: "The end", dueAt: due }, 200);
  await host.request(pdf.read + "/checkpoints/" + checkpoints[1].id + "/complete", "PUT", {}, 200);
  assert.deepEqual((await continuing(ada)).reading.nextCheckpoint, { label: "Halfway", dueAt: null });
  await ada.request(pdf.read + "/checkpoints/" + checkpoints[0].id + "/complete", "PUT", {}, 200);
  assert.deepEqual((await continuing(ada)).reading.nextCheckpoint, { label: "The end", dueAt: due });
  await ada.request(pdf.read + "/checkpoints/" + checkpoints[1].id + "/complete", "PUT", {}, 200);
  assert.equal((await continuing(ada)).reading.nextCheckpoint, null);

  // A place saved against an earlier copy is skipped even before the cleanup trigger removes it.
  DB.prepare("UPDATE reader_positions SET copy_id = ? WHERE read_id = ? AND account_id = ?").bind(crypto.randomUUID(), pdf.readID, ada.id).run();
  assert.equal(await current(ada), audio.readID);
  await place(ada, pdf, base + 5, pdfPlace);
  assert.equal(await current(ada), pdf.readID);
  // An archived read is not continued.
  await host.request(pdf.club + "/reads", "POST", { title: "Lantern Notes, Part Two", checkpoints: [] }, 201);
  assert.equal(await current(ada), audio.readID);

  // The session and the account are re-checked inside the query; a disabled account sees nothing even with a session that still exists.
  const tokenHash = await hash(ada.token);
  assert.equal((await direct({ env: { DB, CLUB_MEDIA: {} }, user: ada.id, tokenHash })).reading.readID, audio.readID);
  assert.deepEqual(await direct({ env: { DB, CLUB_MEDIA: {} }, user: ada.id, tokenHash: "0".repeat(64) }), { reading: null });
  DB.prepare("UPDATE accounts SET disabled_at = ? WHERE id = ?").bind(Date.now(), ada.id).run();
  await continuing(ada, 401);
  assert.deepEqual(await direct({ env: { DB, CLUB_MEDIA: {} }, user: ada.id, tokenHash }), { reading: null });
  DB.prepare("UPDATE accounts SET disabled_at = NULL WHERE id = ?").bind(ada.id).run();
  // Without hosted media there is nothing the browser reader could open.
  assert.deepEqual(await direct({ env: {}, user: ada.id, tokenHash }), { reading: null });

  // Leaving or being removed ends it, even for a row the membership trigger did not delete.
  await ada.request(audio.club + "/leave", "POST", {}, 200);
  insert(audio, base + 90);
  assert.equal(await current(ada), epub.readID);
  await host.request(epub.club + "/members/" + ada.id, "DELETE", undefined, 200);
  insert(epub, base + 91);
  assert.deepEqual(await continuing(ada), { reading: null });
  assert.equal(await current(ben), epub.readID);
});

test("the continue reading card links to the reader and stays out of the feed's way", async () => {
  const node = (tag, attributes = {}, ...children) => ({ tag, attributes, children: children.flat(Infinity).filter((child) => child != null && child !== false) });
  const textOf = (item) => (typeof item === "string" ? item : item.children.map(textOf).join(" "));
  const find = (item, tag) => (typeof item === "string" ? null : item.tag === tag ? item : item.children.map((child) => find(child, tag)).find(Boolean) ?? null);
  const calls = [];
  const ui = (answer, features = ["continue-reading"]) => ({ node, has: (feature) => features.includes(feature), day: (value) => "day " + value,
    cover: (book) => node("span", { class: "cover", "aria-hidden": "true" }, book.title), quiet: (text) => node("p", { class: "quiet" }, text),
    title: (text) => node("h2", {}, text),
    api: async (path) => { calls.push(path); if (answer instanceof Error) throw answer; return answer; } });
  const failure = (status) => Object.assign(new Error("failed"), { status });
  const reading = { clubID: "club-1", clubName: "Lantern Readers", readID: "read-1", title: "The Lantern Road", author: "Fixture Author",
    kind: "audio", fraction: null, nextCheckpoint: { label: "The end", dueAt: 5 } };

  assert.equal(await continueReading(ui({ reading }, [])), null);
  assert.deepEqual(calls, [], "an instance without saved places is not asked");
  for (const answer of [failure(500), failure(404), new TypeError("network"), { reading: null }]) assert.equal(await continueReading(ui(answer)), null);
  await assert.rejects(continueReading(ui(failure(401))), (error) => error.status === 401);
  assert.deepEqual(calls.at(-1), "me/continue-reading");

  const card = await continueReading(ui({ reading }));
  assert.equal(card.attributes.class, "panel continue-reading");
  assert.equal(card.attributes["aria-labelledby"], find(card, "h2").id);
  const link = find(card, "a");
  assert.deepEqual([link.attributes.href, link.attributes.class, textOf(link)], ["/reader/#club=club-1&read=read-1", "copy-download primary", "Continue listening"]);
  assert.match(link.attributes["aria-label"], /^Continue listening The Lantern Road with Lantern Readers$/u);
  assert.match(textOf(card), /Fixture Author · Lantern Readers/u);
  assert.match(textOf(card), /Next checkpoint: The end, due day 5/u);
  assert.ok(!/% through/u.test(textOf(card)));

  const reader = await continueReading(ui({ reading: { ...reading, kind: "epub", fraction: 0.999, author: null, nextCheckpoint: { label: "Halfway", dueAt: null } } }));
  assert.equal(textOf(find(reader, "a")), "Continue reading");
  assert.match(textOf(reader), /99% through/u);
  assert.match(textOf(reader), /Next checkpoint: Halfway(?!,)/u);
});
