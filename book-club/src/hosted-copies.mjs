import { HTTPError, response, text } from "./http.mjs";
import { grantedCatalogs } from "./catalog.mjs";
import { catalogGranted, manages } from "./permissions.mjs";
import { live } from "./social.mjs";

const canShare = (c) => c.account.canHost || c.account.role === "admin";
const retryUnavailable = () => new HTTPError(410,
  "This earlier selection can no longer be retried. Browse the library and choose the book again.", "retry_unavailable");

export async function hostedManifest(c, read) {
  if (!c.env.CLUB_MEDIA) return null;
  const row = await c.first("SELECT manifest FROM hosted_copies WHERE read_id = ?", read);
  return row ? JSON.parse(row.manifest) : null;
}

async function retryable(c, media, club, read) {
  const context = media.retryContext(read);
  if (!context || context.club !== club) return null;
  const session = live(c);
  const allowed = await c.first(`SELECT 1 WHERE ${session.sql} AND ${manages} AND ${catalogGranted}
    AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND (role = 'admin' OR can_host = 1))
    AND EXISTS (SELECT 1 FROM reads WHERE id = ? AND club_id = ? AND closed_at IS NULL)`,
  ...session.args, club, c.user, c.user, c.user, context.catalog, c.user, c.user, read, club);
  if (c.env.CATALOGS?.get(context.catalog) !== context.source || !context.source.acquire) {
    media.discardRetry(read);
    return null;
  }
  return allowed ? context : null;
}

export async function hostedCopyRoutes(c) {
  const [root, club, section, read, resource, copyID, files, index] = c.path;
  const media = c.env.CLUB_MEDIA;
  if (!media || root !== "clubs" || !club || section !== "reads" || !read || resource !== "copy") return null;
  const member = await c.requireMembership(club, c.method === "DELETE" || c.method === "POST");
  const { closedAt } = await c.requireRead(club, read, c.method === "POST");
  if (!copyID && c.method === "GET") {
    const status = media.status(read);
    const context = member.manager && closedAt === null && canShare(c) && !status.importing && status.error ?
      await retryable(c, media, club, read) : null;
    return response({
      copy: await hostedManifest(c, read), importing: status.importing,
      error: member.manager ? status.error : null,
      retry: context ? { sourceID: context.source.id, sourceName: context.source.name } : null,
    });
  }
  if (!copyID && c.method === "POST") {
    if (!canShare(c)) throw new HTTPError(403, "An instance administrator must allow you to host shared copies.", "hosting_not_allowed");
    const input = await c.body();
    const sourceID = text(input.sourceID, 48);
    const source = (await grantedCatalogs(c)).find((entry) => entry.id === sourceID);
    const publicationID = text(input.publicationID, 64);
    if (!["ebook", "audiobook"].includes(input.format)) throw new HTTPError(400, "Choose an ebook or audiobook.");
    if (!source) throw new HTTPError(404, "This catalog is unavailable.");
    if (!source.acquire) throw new HTTPError(404, "This catalog does not host copies.");
    let selection;
    try { selection = source.acquire(publicationID, input.format); }
    catch (error) {
      if (error instanceof HTTPError && error.status === 404) throw new HTTPError(404, error.message, "selection_expired");
      throw error;
    }
    media.start(read, club, c.user, selection, sourceID, source);
    return response({ importing: true }, 202);
  }
  if (copyID === "retry" && files === undefined && c.method === "POST") {
    if (!canShare(c)) throw new HTTPError(403, "An instance administrator must allow you to host shared copies.", "hosting_not_allowed");
    const context = await retryable(c, media, club, read);
    if (!context) throw retryUnavailable();
    media.retry(read, club, c.user, context.source);
    return response({ importing: true }, 202);
  }
  if (!copyID && c.method === "DELETE") {
    await media.remove(read, club, c.user);
    return response({ ok: true });
  }
  if (copyID && files === "files" && /^\d{1,3}$/u.test(index ?? "") && ["GET", "HEAD"].includes(c.method)) {
    const manifest = await hostedManifest(c, read);
    if (manifest?.id !== copyID || !manifest.files[Number(index)]) throw new HTTPError(404, "This club copy is unavailable.");
    return media.download(manifest, Number(index), c.request);
  }
  return null;
}
