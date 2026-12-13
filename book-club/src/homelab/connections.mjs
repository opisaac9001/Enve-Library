import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { authority, denied } from "../admin.mjs";
import { HTTPError, response, text } from "../http.mjs";
import { createCatalogs } from "./catalogs.mjs";

const unavailable = () => new HTTPError(502, "Could not connect to the library. Check its address, credentials, and availability.", "connection_failed");
const expired = () => new HTTPError(409, "This connection check expired. Connect again before saving.", "probe_expired");
const credential = (value) => typeof value === "string" && value.length > 0 && value.length <= 8192 && !/[\r\n]/u.test(value);

function serverURL(value, feed = false) {
  try {
    const url = new URL(value);
    if (typeof value !== "string" || value.length > 2048 || !["https:", "http:"].includes(url.protocol) || url.username || url.password || (!feed && url.search) || url.hash) throw new Error();
    if (!feed) url.pathname = url.pathname.replace(/\/+$/u, "") + "/";
    return url.href;
  } catch { throw new HTTPError(400, "Enter the server's HTTP or HTTPS address without credentials, a query, or a fragment."); }
}

async function providerJSON(url, { authorization, body, refreshToken } = {}) {
  try {
    const result = await fetch(url, {
      method: body || refreshToken ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { Accept: "application/json", ...(authorization ? { Authorization: authorization } : {}),
        ...(body ? { "Content-Type": "application/json", "x-return-tokens": "true" } : {}),
        ...(refreshToken ? { "x-refresh-token": refreshToken } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!result.ok || !result.body) {
      await result.body?.cancel();
      throw unavailable();
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of result.body) {
      size += chunk.length;
      if (size > 2_097_152) throw unavailable();
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { throw unavailable(); }
}

function tokens(data, grimmory = false) {
  const user = grimmory ? data : data?.user;
  const token = user?.refreshToken ? user.accessToken : user?.token;
  if (!credential(token) || (user?.refreshToken && !credential(user.refreshToken))) throw unavailable();
  return { authorization: "Bearer " + token, ...(user?.refreshToken ? { refreshToken: user.refreshToken } : {}) };
}

function publicConnection(record) {
  const { id, name, type, url, libraryName, libraryId, shareFiles, api } = record;
  return { id, name, type, url, libraryID: libraryId ?? null, libraryName: libraryName ?? null,
    auth: record.auth ?? (type === "opds" || (type === "grimmory" && !api) ? "opds" : "password"), shareFiles, managed: true };
}

export function createConnections({ file, catalogs, DB }) {
  const configured = new Set(catalogs.keys());
  const records = new Map();
  const probes = new Map();
  const refreshing = new Map();
  const currentAdmin = (c) => {
    const live = authority({ ...c, now: Date.now() });
    if (!DB.prepare(`SELECT 1 WHERE ${live.sql}`).bind(...live.args).first()) throw denied();
  };
  const persist = (next) => {
    if (!file) return;
    const temporary = file + "." + randomUUID();
    const descriptor = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(descriptor, JSON.stringify([...next.values()]) + "\n");
      fsyncSync(descriptor);
    } catch (error) {
      unlinkSync(temporary);
      throw error;
    } finally { closeSync(descriptor); }
    try { renameSync(temporary, file); }
    catch (error) { unlinkSync(temporary); throw error; }
  };
  const authorization = (record) => async (refresh = false, previous) => {
    if (records.get(record.id) !== record) throw unavailable();
    if (!refresh || !record.refreshToken || previous !== record.authorization) return record.authorization;
    if (!refreshing.has(record.id)) {
      const request = (async () => {
        const native = record.type === "grimmory";
        const nextTokens = tokens(await providerJSON(new URL(native ? "api/v1/auth/refresh" : "auth/refresh", record.url),
          native ? { body: { refreshToken: record.refreshToken } } : { refreshToken: record.refreshToken }), native);
        if (records.get(record.id) !== record) throw unavailable();
        const updated = { ...record, ...nextTokens };
        const next = new Map(records).set(record.id, updated);
        persist(next);
        Object.assign(record, nextTokens);
        return record.authorization;
      })().finally(() => refreshing.delete(record.id));
      refreshing.set(record.id, request);
    }
    return refreshing.get(record.id);
  };
  const build = (record, resolve) => createCatalogs([record], {}, () => resolve ?? record.authorization).get(record.id);
  if (file && existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (!Array.isArray(saved) || saved.length + catalogs.size > 32) throw new Error();
      for (const record of saved) {
        if (configured.has(record.id) || records.has(record.id) || !["grimmory", "audiobookshelf", "opds"].includes(record.type) ||
          (record.authorization !== null && !credential(record.authorization)) || (record.refreshToken && !credential(record.refreshToken))) throw new Error();
        record.url = serverURL(record.url, record.type === "opds");
        records.set(record.id, record);
        catalogs.set(record.id, build(record, authorization(record)));
      }
    } catch { throw new Error("The saved library connections could not be loaded. Check the private connections file."); }
  }

  async function probe(c) {
    await c.rateLimit("library-connect", c.user, 12, 60_000);
    const input = await c.body();
    if (!["grimmory", "audiobookshelf", "opds"].includes(input.type)) throw new HTTPError(400, "Choose Grimmory, Audiobookshelf, or OPDS.");
    if (input.auth !== undefined && !(input.type === "grimmory" ? ["password", "opds"] : input.type === "audiobookshelf" ? ["password", "token"] : ["password", "opds"]).includes(input.auth)) {
      throw new HTTPError(400, "Choose a supported sign-in method.");
    }
    const url = serverURL(input.url, input.type === "opds");
    const native = input.type === "grimmory" && input.auth !== "opds";
    let secrets;
    if (input.type === "audiobookshelf" && input.token !== undefined) {
      if (!credential(input.token) || input.username !== undefined || input.password !== undefined) throw new HTTPError(400, "Enter an API key or a username and password, not both.");
      secrets = { authorization: "Bearer " + input.token };
    } else if (input.type === "opds" && input.username === undefined && input.password === undefined) {
      secrets = { authorization: null };
    } else {
      if (input.token !== undefined || !credential(input.username) || !credential(input.password) || ((!native && input.type !== "audiobookshelf") && input.username.includes(":"))) {
        throw new HTTPError(400, "Enter the library username and password.");
      }
      secrets = native || input.type === "audiobookshelf"
        ? tokens(await providerJSON(new URL(native ? "api/v1/auth/login" : "login", url), { body: { username: input.username, password: input.password } }), native)
        : { authorization: "Basic " + Buffer.from(input.username + ":" + input.password).toString("base64") };
    }
    const record = { id: "connected-" + randomUUID(), name: "Library", type: input.type, url, ...(native ? { api: true } : {}), auth: native ? "password" : input.type === "audiobookshelf" ? (input.token === undefined ? "password" : "token") : "opds", ...secrets, shareFiles: false };
    let libraries = [];
    if (native || record.type === "audiobookshelf") {
      const data = await providerJSON(new URL(native ? "api/v1/libraries" : "api/libraries", url), { authorization: secrets.authorization });
      const available = native ? data : data.libraries;
      if (!Array.isArray(available)) throw unavailable();
      libraries = available.filter((library) => library && (native || library.mediaType === "book") &&
        (native ? Number.isSafeInteger(library.id) && library.id > 0 : typeof library.id === "string" && /^[a-z0-9_-]{1,100}$/iu.test(library.id)) && typeof library.name === "string")
        .slice(0, 100).map(({ id, name }) => ({ id: String(id), name: text(name, 160) }));
      if (!libraries.length) throw new HTTPError(422, "This account has no accessible book libraries. Grant it a library on the server first.");
    } else {
      await build(record).browse("");
    }
    currentAdmin(c);
    const now = Date.now();
    for (const [id, pending] of probes) if (pending.expiresAt <= now || pending.session === c.tokenHash) probes.delete(id);
    if (probes.size >= 64) throw new HTTPError(429, "Too many pending connections. Try again in a few minutes.");
    const probeID = randomUUID();
    const expiresAt = now + 300_000;
    probes.set(probeID, { record, libraries, session: c.tokenHash, expiresAt });
    return response({ probeID, expiresAt, libraries });
  }

  async function save(c) {
    const input = await c.body();
    const pending = probes.get(input.probeID);
    if (!pending || pending.session !== c.tokenHash || pending.expiresAt <= Date.now()) throw expired();
    const name = text(input.name, 72);
    if (!name.trim() || typeof input.shareFiles !== "boolean") throw new HTTPError(400, "Name the connection and choose whether it may share files.");
    const record = { ...pending.record, name, shareFiles: input.shareFiles };
    if (record.type === "audiobookshelf" || record.api) {
      const library = pending.libraries.find(({ id }) => id === input.libraryID);
      if (!library) throw new HTTPError(400, "Choose one of the available libraries.");
      record.libraryId = library.id;
      record.libraryName = library.name;
    }
    if (input.replaceID !== undefined) {
      const previous = records.get(input.replaceID);
      if (!previous || previous.type !== record.type || previous.url !== record.url || previous.libraryId !== record.libraryId || Boolean(previous.api) !== Boolean(record.api)) {
        throw new HTTPError(409, "Reconnect to the same server and library, or add it as a new connection.");
      }
      record.id = previous.id;
    } else if (catalogs.size >= 32) throw new HTTPError(409, "Disconnect a library before adding another. The limit is 32.");
    const catalog = build(record, authorization(record));
    currentAdmin(c);
    persist(new Map(records).set(record.id, record));
    records.set(record.id, record);
    catalogs.set(record.id, catalog);
    probes.delete(input.probeID);
    return response(publicConnection(record), 201);
  }

  return {
    async handle(c) {
      currentAdmin(c);
      const [, , id, action] = c.path;
      if (c.path.length === 2 && c.method === "GET") return response({ connections: [...catalogs.values()].map((catalog) => records.has(catalog.id)
        ? publicConnection(records.get(catalog.id))
        : { id: catalog.id, name: catalog.name, type: catalog.type, shareFiles: Boolean(catalog.acquire), managed: false }) });
      if (c.path.length === 3 && id === "probe" && c.method === "POST") return probe(c);
      if (c.path.length === 2 && c.method === "POST") return save(c);
      if (c.path.length === 4 && action === "test" && c.method === "POST") {
        await c.rateLimit("library-test", c.user, 12, 60_000);
        const catalog = catalogs.get(id);
        if (!catalog) throw new HTTPError(404, "This library connection is unavailable.");
        await catalog.browse("");
        currentAdmin(c);
        return response({ ok: true });
      }
      if (c.path.length === 3 && c.method === "DELETE") {
        if (!records.has(id)) throw new HTTPError(404, "This connection is managed in the server configuration.");
        const next = new Map(records);
        next.delete(id);
        currentAdmin(c);
        persist(next);
        records.delete(id);
        catalogs.delete(id);
        DB.prepare("DELETE FROM catalog_grants WHERE catalog_id = ?").bind(id).run();
        return response({ ok: true });
      }
      throw new HTTPError(404, "Not found.");
    },
  };
}
