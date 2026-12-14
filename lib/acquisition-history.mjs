import { check, digest, integer } from './common.mjs'

const pageSize = 30

export function acquisitionHistory(db, sources, messages) {
  const fields = 'job, attempt, state, at, indexer, title, format, bytes, reason'
  const snapshot = j => `${j}.id, ${j}.attempt, ${j}.state, ${j}.phase, ${j}.indexer,
    json_extract(${j}.candidate, '$.title'), json_extract(${j}.candidate, '$.format'),
    json_extract(${j}.candidate, '$.bytes'), ${j}.reason`
  db.exec(`
    CREATE TABLE IF NOT EXISTS acquisition_events(
      id INTEGER PRIMARY KEY, job TEXT NOT NULL, attempt INTEGER NOT NULL, state TEXT NOT NULL,
      at INTEGER NOT NULL, indexer TEXT NOT NULL, title TEXT NOT NULL, format TEXT, bytes INTEGER, reason TEXT
    );
    CREATE INDEX IF NOT EXISTS acquisition_events_job ON acquisition_events(job, id);
    CREATE TRIGGER IF NOT EXISTS acquisition_created AFTER INSERT ON acquisition_jobs BEGIN
      INSERT INTO acquisition_events(${fields}) VALUES(${snapshot('NEW')});
    END;
    CREATE TRIGGER IF NOT EXISTS acquisition_transition AFTER UPDATE OF state ON acquisition_jobs
    WHEN NEW.state <> OLD.state BEGIN
      INSERT INTO acquisition_events(${fields}) VALUES(${snapshot('NEW')});
    END;
    INSERT INTO acquisition_events(${fields})
      SELECT ${snapshot('j')} FROM acquisition_jobs j
      WHERE NOT EXISTS (SELECT 1 FROM acquisition_events WHERE job=j.id);
  `)

  const latest = db.prepare('SELECT max(id) AS id FROM acquisition_events WHERE job=?')
  const page = db.prepare('SELECT * FROM acquisition_events WHERE job=? AND id<? ORDER BY id DESC LIMIT ?')
  function revision(id) {
    return digest(id + ':' + latest.get(id).id)
  }

  function history(id, before) {
    if (before != null) check(typeof before === 'string' && /^[1-9]\d*$/.test(before))
    const rows = page.all(id, before == null ? Number.MAX_SAFE_INTEGER : integer(Number(before)), pageSize + 1)
    const events = rows.slice(0, pageSize).map(row => ({
      id: row.id, attempt: row.attempt, status: row.state, message: row.reason ?? messages[row.state],
      at: new Date(row.at).toISOString(), indexer: sources.get(row.indexer)?.index.name ?? row.indexer,
      release: { title: row.title, bytes: row.bytes, ...(row.format && { format: row.format }) },
    }))
    return { events, nextBefore: rows.length > pageSize ? events.at(-1).id : null }
  }
  return { revision, history }
}
