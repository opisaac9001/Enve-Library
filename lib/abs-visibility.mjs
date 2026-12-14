import { check } from './common.mjs'

const textPosition = data => `json_array(${data}->'$.text.percentage',${data}->'$.text.page',${data}->'$.text.locator')`

export function absVisibility(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS abs_hidden_items(
      user INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
      book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, manifest TEXT NOT NULL, PRIMARY KEY(user,book)
    );
    CREATE TABLE IF NOT EXISTS abs_hidden_reading(
      user INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
      book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE,
      version TEXT NOT NULL, PRIMARY KEY(user,book)
    );
    CREATE TABLE IF NOT EXISTS abs_hidden_series(
      user INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
      series TEXT NOT NULL, PRIMARY KEY(user,series)
    );
    CREATE TRIGGER IF NOT EXISTS abs_resume_item AFTER INSERT ON playback
    BEGIN
      DELETE FROM abs_hidden_items WHERE user=new.user AND book=new.book AND
        (position IS NOT json_extract(new.state,'$.globalPositionMs') OR manifest IS NOT json_extract(new.state,'$.manifestRevision'));
    END;
    CREATE TRIGGER IF NOT EXISTS abs_remove_item AFTER DELETE ON playback
    BEGIN
      DELETE FROM abs_hidden_items WHERE user=old.user AND book=old.book;
    END;
    CREATE TRIGGER IF NOT EXISTS abs_resume_reading BEFORE INSERT ON progress
    BEGIN
      DELETE FROM abs_hidden_reading WHERE user=new.user AND book=new.book AND
        (version IS NOT new.version OR new.data->>'$.text.updatedAt' IS NULL OR NOT EXISTS (
          SELECT 1 FROM progress p WHERE p.user=new.user AND p.version=new.version
            AND ${textPosition('p.data')}=${textPosition('new.data')}));
    END;
    CREATE TRIGGER IF NOT EXISTS abs_remove_reading AFTER DELETE ON progress
    BEGIN
      DELETE FROM abs_hidden_reading WHERE user=old.user AND book=old.book AND version=old.version;
    END;
  `)
  const local = db.prepare('SELECT 1 FROM abs_hidden_items WHERE user=? AND book=?')
  const hide = db.prepare(`INSERT OR REPLACE INTO abs_hidden_items(user,book,position,manifest)
    SELECT user,book,json_extract(state,'$.globalPositionMs'),json_extract(state,'$.manifestRevision')
    FROM playback WHERE user=? AND book=? AND json_extract(state,'$.resetAt') IS NULL`)
  const show = db.prepare('DELETE FROM abs_hidden_items WHERE user=? AND book=?')
  const hideReading = db.prepare(`INSERT OR REPLACE INTO abs_hidden_reading(user,book,version)
    SELECT user,book,version FROM abs_text_positions WHERE user=? AND book=? AND version=?`)
  const showReading = db.prepare('DELETE FROM abs_hidden_reading WHERE user=? AND book=?')
  const hideSeries = db.prepare('INSERT OR IGNORE INTO abs_hidden_series VALUES(?,?)')
  const showSeries = db.prepare('DELETE FROM abs_hidden_series WHERE user=? AND series=?')
  const hasSeries = db.prepare('SELECT 1 FROM abs_hidden_series WHERE user=? LIMIT 1')
  const series = db.prepare(`SELECT h.series FROM abs_hidden_series h WHERE h.user=? AND h.series IN
    (SELECT id FROM abs_series WHERE library IN (SELECT value FROM json_each(?))) ORDER BY h.series`)

  function setItem(user, book, hidden) {
    check(typeof hidden === 'boolean')
    if (hidden) check(hide.run(user, book).changes, 404)
    else show.run(user, book)
  }

  function setReading(user, book, version, hidden) {
    check(typeof hidden === 'boolean')
    if (hidden) check(hideReading.run(user, book, version).changes, 404)
    else showReading.run(user, book)
  }

  function setSeries(user, id, hidden) {
    if (hidden) hideSeries.run(user, id)
    else showSeries.run(user, id)
  }

  function hiddenSeries(account) {
    if (!hasSeries.get(account.id)) return []
    const ids = account.assignedLibraries.map(library => library.id)
    return series.all(account.id, JSON.stringify(ids)).map(row => row.series)
  }

  return {
    setItem, setReading, setSeries, hiddenSeries,
    hidden: (user, book) => !!local.get(user, book),
  }
}
