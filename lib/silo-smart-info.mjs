import { check, transaction } from './common.mjs'

const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
const limit = 1050
const manualMax = owner => `(SELECT max(i.sort_order) FROM silo_collection_info i
  JOIN local_collections c ON c.id=i.collection WHERE c.owner=${owner})`
const smartMax = user => `(SELECT max(s.sort_order) FROM silo_smart_info s
  JOIN smart_scopes p ON p.id=s.scope WHERE p.user=${user})`

export function siloSmartInfo(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS silo_smart_info(
      scope INTEGER PRIMARY KEY REFERENCES smart_scopes(id) ON DELETE CASCADE,
      created TEXT NOT NULL, updated TEXT NOT NULL, sort_order INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO silo_smart_info(scope,created,updated,sort_order)
      SELECT p.id,${now},${now},
        coalesce(${manualMax('p.user')}+1,0)+row_number() OVER (PARTITION BY p.user ORDER BY p.id)-1
      FROM smart_scopes p WHERE p.id NOT IN (SELECT scope FROM silo_smart_info);
    DROP TRIGGER IF EXISTS silo_collection_added;
    CREATE TRIGGER IF NOT EXISTS silo_manual_added AFTER INSERT ON local_collections BEGIN
      INSERT OR IGNORE INTO silo_collection_info(collection,sort_order,created,updated)
        VALUES(new.id,max(coalesce(${manualMax('new.owner')},-1),coalesce(${smartMax('new.owner')},-1))+1,${now},${now});
    END;
    CREATE TRIGGER IF NOT EXISTS silo_smart_added AFTER INSERT ON smart_scopes BEGIN
      INSERT OR IGNORE INTO silo_smart_info(scope,created,updated,sort_order)
        VALUES(new.id,${now},${now},max(coalesce(${manualMax('new.user')},-1),coalesce(${smartMax('new.user')},-1))+1);
    END;
    CREATE TRIGGER IF NOT EXISTS silo_smart_changed AFTER UPDATE OF name,rules ON smart_scopes BEGIN
      UPDATE silo_smart_info SET updated=${now} WHERE scope=new.id;
    END`)

  const one = db.prepare('SELECT created,updated,sort_order FROM silo_smart_info WHERE scope=?')
  const manualIds = db.prepare("SELECT id FROM local_collections WHERE owner=? AND name!='Kobo'")
  const smartIds = db.prepare('SELECT id FROM smart_scopes WHERE user=?')
  const reorderManual = db.prepare(`UPDATE silo_collection_info
    SET sort_order=(SELECT key FROM json_each($ids) WHERE value=CAST(collection AS TEXT))
    WHERE collection IN (SELECT CAST(value AS INTEGER) FROM json_each($ids) WHERE value NOT LIKE 'smart-%')`)
  const reorderSmart = db.prepare(`UPDATE silo_smart_info
    SET sort_order=(SELECT key FROM json_each($ids) WHERE value='smart-'||scope)
    WHERE scope IN (SELECT CAST(substr(value,7) AS INTEGER) FROM json_each($ids) WHERE value LIKE 'smart-%')`)

  function dates(id) {
    return one.get(id)
  }

  function order(account, ids) {
    check(Array.isArray(ids) && ids.length <= limit &&
      ids.every(id => typeof id === 'string' && /^(smart-)?[1-9]\d{0,15}$/.test(id)), 400, 'Invalid collection order')
    const unique = new Set(ids)
    check(unique.size === ids.length, 400, 'Collection order must list every collection exactly once')
    transaction(db, () => {
      const current = [
        ...manualIds.all(account.id).map(row => String(row.id)),
        ...smartIds.all(account.id).map(row => `smart-${row.id}`),
      ]
      check(current.length === unique.size && current.every(id => unique.has(id)), 400,
        'Collection order must list every collection exactly once')
      const $ids = JSON.stringify(ids)
      reorderManual.run({ $ids })
      reorderSmart.run({ $ids })
    })
  }

  return { dates, order }
}
