import { code, normalizeCode, text, passFilter } from '../vendor/club/http.mjs'
import { check, digest, integer, timestamp, transaction } from './common.mjs'

const point = (value) => {
  check([0, 25, 50, 75, 100].includes(value))
  return value
}
const now = () => new Date().toISOString()

export function clubs(db, catalog, standalone) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clubs(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,owner INTEGER,invite TEXT UNIQUE,expires INTEGER);
    CREATE TABLE IF NOT EXISTS members(club INTEGER,user INTEGER,name TEXT,PRIMARY KEY(club,user));
    CREATE INDEX IF NOT EXISTS membership ON members(user,club);
    CREATE TABLE IF NOT EXISTS picks(id INTEGER PRIMARY KEY AUTOINCREMENT,club INTEGER,book INTEGER,stage TEXT,finishBy TEXT,closedAt TEXT);
    CREATE INDEX IF NOT EXISTS ballot ON picks(club,stage,id);
    CREATE UNIQUE INDEX IF NOT EXISTS current_pick ON picks(club) WHERE stage='reading';
    CREATE TABLE IF NOT EXISTS votes(pick INTEGER,user INTEGER,PRIMARY KEY(pick,user));
    CREATE TABLE IF NOT EXISTS checkpoints(pick INTEGER,user INTEGER,progress INTEGER,PRIMARY KEY(pick,user));
    CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY AUTOINCREMENT,pick INTEGER,user INTEGER,author TEXT,body TEXT,checkpoint INTEGER,postedAt TEXT);
    CREATE INDEX IF NOT EXISTS discussion ON posts(pick,checkpoint,id);
    CREATE TABLE IF NOT EXISTS meetings(id INTEGER PRIMARY KEY AUTOINCREMENT,pick INTEGER UNIQUE,startsAt TEXT,checkpoint INTEGER);
    CREATE TABLE IF NOT EXISTS attendance(meeting INTEGER,user INTEGER,PRIMARY KEY(meeting,user))`)
  const get = (sql, ...args) => db.prepare(sql).get(...args)
  const rows = (sql, ...args) => db.prepare(sql).all(...args)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  const current = (id) => get("SELECT * FROM picks WHERE club=? AND stage='reading'", id)
  const member = (id, user) => {
    const club = get(
      'SELECT c.* FROM clubs c JOIN members m ON m.club=c.id WHERE c.id=? AND m.user=?',
      id,
      user,
    )
    check(club, 404, 'Club unavailable')
    return { id, name: club.name, host: club.owner === user }
  }
  const memberships = (user) =>
    rows(
      'SELECT c.id,c.name,c.owner FROM clubs c JOIN members m ON m.club=c.id WHERE m.user=? ORDER BY c.name LIMIT 50',
      user,
    ).map(({ id, name, owner }) => ({ id, name, host: owner === user }))

  async function agenda(client, bookId) {
    const active = rows(
      `SELECT p.id,p.club clubId,c.name,p.book bookId,p.finishBy,t.startsAt,t.checkpoint
      FROM members m JOIN clubs c ON c.id=m.club JOIN picks p ON p.club=m.club
      LEFT JOIN meetings t ON t.pick=p.id WHERE m.user=? AND p.stage='reading' LIMIT 50`,
      client.user,
    )
    const visible = await catalog.batch(client, [...new Set(active.map((a) => a.bookId))])
    const joined = new Set(memberships(client.user).map(club => club.id))
    const list = active.filter((a) => joined.has(a.clubId) && visible.has(a.bookId) && (!bookId || a.bookId === bookId))
    return list.map((a) =>
      bookId ? member(a.clubId, client.user) : { ...a, title: visible.get(a.bookId).title },
    )
  }

  function messages(pick, user, through, before) {
    const posts = rows(
      `SELECT id,user,author,body,checkpoint,postedAt FROM posts
      WHERE pick=? AND checkpoint=? AND id<? ORDER BY id DESC LIMIT 26`,
      pick,
      through,
      before,
    )
    const next = posts.length > 25 ? posts[24].id : null
    return {
      posts: posts.slice(0, 25).map(({ user: writer, ...post }) => ({ ...post, mine: writer === user })),
      next,
    }
  }

  const progress = (id, user) =>
    get('SELECT progress FROM checkpoints WHERE pick=? AND user=?', id, user)?.progress ?? 0

  function read(pick, user, title) {
    const { id, book: bookId, finishBy } = pick
    const through = progress(id, user)
    const meeting = get(
      `SELECT m.id,m.startsAt,m.checkpoint,count(a.user) going,max(a.user=?) attending
      FROM meetings m LEFT JOIN attendance a ON a.meeting=m.id WHERE m.pick=? GROUP BY m.id`,
      user,
      id,
    )
    const posts = [],
      olderCheckpoints = []
    for (let level = 0; level <= through; level += 25) {
      const thread = messages(id, user, level, Number.MAX_SAFE_INTEGER)
      posts.push(...thread.posts)
      if (thread.next) olderCheckpoints.push(level)
    }
    return {
      id,
      bookId,
      title,
      finishBy,
      progress: through,
      offline: 0,
      posts,
      olderCheckpoints,
      meeting: meeting ? { ...meeting, attending: !!meeting.attending } : null,
    }
  }

  async function room(client, id) {
    const choices = rows(
      `SELECT p.id,p.book,count(v.user) votes,max(v.user=?) mine
      FROM picks p LEFT JOIN votes v ON v.pick=p.id WHERE p.club=? AND p.stage='ballot' GROUP BY p.id LIMIT 49`,
      client.user,
      id,
    )
    const active = current(id)
    const books = await catalog.batch(client, [
      ...new Set([...choices, active].filter(Boolean).map((p) => p.book)),
    ])
    const club = member(id, client.user)
    const ballot = choices
      .filter((p) => books.has(p.book))
      .map((p) => ({
        id: p.id,
        bookId: p.book,
        title: books.get(p.book).title,
        votes: p.votes,
        mine: !!p.mine,
      }))
    const restricted = !!active && !books.has(active.book)
    return {
      ...club,
      ...(club.host && { invitationExpiresAt: get('SELECT expires FROM clubs WHERE id=? AND invite IS NOT NULL AND expires>?',
        id, Date.now())?.expires ?? null }),
      readers: get('SELECT count(*) n FROM members WHERE club=?', id).n,
      restricted,
      ballot,
      current: active && !restricted ? read(active, client.user, books.get(active.book).title) : null,
    }
  }

  async function browse(client, parts, query) {
    const [key, action, pickId, last] = parts
    const { user } = client
    if (!key) return memberships(user)
    if (key === 'agenda') return agenda(client)
    if (key === 'reading') return agenda(client, integer(+action))
    const id = integer(+key)
    const club = member(id, user)
    if (!action) return room(client, id)
    if (action === 'members') {
      check(club.host, 403)
      const members = rows(
        'SELECT user id,name FROM members WHERE club=? AND user<>? AND user>? ORDER BY user LIMIT 26',
        id,
        user,
        integer(+(query.get('after') ?? 0), 0),
      )
      return { members: members.slice(0, 25), next: members.length > 25 ? members[24].id : null }
    }
    const before = integer(+(query.get('before') ?? Number.MAX_SAFE_INTEGER))
    if (action === 'archive' && !pickId) {
      const picks = rows(
        "SELECT * FROM picks WHERE club=? AND stage='past' AND id<? ORDER BY id DESC LIMIT 26",
        id,
        before,
      )
      const books = await catalog.batch(
        client,
        picks.map((p) => p.book),
      )
      member(id, user)
      return {
        picks: picks
          .slice(0, 25)
          .filter((p) => books.has(p.book))
          .map((p) => ({ id: p.id, title: books.get(p.book).title, closedAt: p.closedAt })),
        next: picks.length > 25 ? picks[24].id : null,
      }
    }
    const pick = get("SELECT * FROM picks WHERE club=? AND id=? AND stage!='ballot'", id, integer(+pickId))
    check(pick, 404)
    const book = await catalog.detail(client, pick.book)
    member(id, user)
    if (action === 'archive' && pick.stage === 'past') return read(pick, user, book.title)
    check(action === 'reads' && last === 'posts', 404)
    const checkpoint = point(+query.get('checkpoint'))
    check(checkpoint <= progress(pick.id, user), 403)
    return messages(pick.id, user, checkpoint, before)
  }

  async function change(client, parts, body) {
    const [key, action] = parts
    const { user, username } = client
    if (!key || key === 'join')
      return transaction(db, () => {
        if (standalone) check(get('SELECT 1 FROM local_accounts WHERE id=?', user), 401)
        check(memberships(user).length < 50, 409)
        let id
        if (!key) {
          const name = text(body.name, 100)
          passFilter(process.env, name)
          id = run('INSERT INTO clubs(name,owner) VALUES(?,?)', name, user).lastInsertRowid
        } else {
          const invite = digest(normalizeCode(body.code, 10))
          const row = get(
            'UPDATE clubs SET invite=NULL WHERE invite=? AND expires>? RETURNING id',
            invite,
            Date.now(),
          )
          check(row, 404, 'Invitation unavailable')
          id = row.id
        }
        check(run('INSERT OR IGNORE INTO members VALUES(?,?,?)', id, user, username).changes, 409)
        return { id }
      })
    const id = integer(+key)
    const club = member(id, user)
    if (['invite', 'revoke-invite', 'start', 'finish', 'meeting', 'cancel', 'transfer'].includes(action)) check(club.host, 403)
    if (action === 'invite') {
      const invite = code(10)
      const expires = Date.now() + 86400000
      run('UPDATE clubs SET invite=?,expires=? WHERE id=?', digest(invite), expires, id)
      return { code: invite, expiresAt: expires }
    }
    if (action === 'revoke-invite') {
      check(run('UPDATE clubs SET invite=NULL,expires=NULL WHERE id=? AND expires=? AND invite IS NOT NULL',
        id, integer(body.expiresAt)).changes, 409, 'This invitation changed. Refresh the club.')
      return
    }
    if (action === 'transfer') {
      const successor = integer(body.userId)
      check(successor !== user && get('SELECT 1 FROM members WHERE club=? AND user=?', id, successor), 409)
      run('UPDATE clubs SET owner=?,invite=NULL,expires=NULL WHERE id=?', successor, id)
      return
    }
    if (action === 'leave') {
      check(!club.host, 409, 'Transfer the club before leaving')
      return transaction(db, () => {
        run('DELETE FROM members WHERE club=? AND user=?', id, user)
        run('DELETE FROM votes WHERE user=? AND pick IN (SELECT id FROM picks WHERE club=?)', user, id)
        run('DELETE FROM checkpoints WHERE user=? AND pick IN (SELECT id FROM picks WHERE club=?)', user, id)
        run(
          'DELETE FROM attendance WHERE user=? AND meeting IN (SELECT m.id FROM meetings m JOIN picks p ON p.id=m.pick WHERE p.club=?)',
          user,
          id,
        )
      })
    }
    if (action === 'nominate') {
      const book = await catalog.detail(client, integer(body.bookId))
      member(id, user)
      check(!get("SELECT 1 FROM picks WHERE club=? AND book=? AND stage!='past'", id, book.id), 409)
      check(get("SELECT count(*) n FROM picks WHERE club=? AND stage='ballot'", id).n < 49, 409)
      run("INSERT INTO picks(club,book,stage) VALUES(?,?,'ballot')", id, book.id)
      return
    }
    const pick = integer(body.pickId)
    const choice = get('SELECT * FROM picks WHERE club=? AND id=?', id, pick)
    check(choice, 404)
    await catalog.detail(client, choice.book)
    check(member(id, user).host === club.host, 409)
    check(get('SELECT stage FROM picks WHERE id=?', pick).stage === choice.stage, 409)
    if (action === 'vote') {
      check(choice.stage === 'ballot', 409)
      if (body.expectedVote !== undefined)
        check(body.expectedVote === !!get('SELECT 1 FROM votes WHERE pick=? AND user=?', pick, user), 409)
      if (!run('DELETE FROM votes WHERE pick=? AND user=?', pick, user).changes)
        run('INSERT INTO votes VALUES(?,?)', pick, user)
      return
    }
    if (action === 'start') {
      check(choice.stage === 'ballot', 409)
      const previous = current(id)?.id ?? null
      check((body.expectedCurrentPickId === undefined ? null : body.expectedCurrentPickId) === previous, 409)
      return transaction(db, () => {
        if (previous) run("UPDATE picks SET stage='past',closedAt=? WHERE id=?", now(), previous)
        run(
          "UPDATE picks SET stage='reading',finishBy=? WHERE id=?",
          body.finishBy ? timestamp(body.finishBy) : null,
          pick,
        )
      })
    }
    check(choice.stage === 'reading', 409)
    if (action === 'checkpoint' || action === 'discuss') {
      if (body.expectedProgress !== undefined) check(body.expectedProgress === progress(pick, user), 409)
    }
    if (action === 'meeting' || action === 'cancel' || action === 'attend') {
      const planned = get('SELECT id,startsAt,checkpoint FROM meetings WHERE pick=?', pick)
      if (body.expectedMeetingId !== undefined) check(body.expectedMeetingId === (planned?.id ?? null), 409)
      if (body.expectedStartsAt !== undefined) check(body.expectedStartsAt === (planned?.startsAt ?? null), 409)
      if (body.expectedCheckpoint !== undefined) check(body.expectedCheckpoint === (planned?.checkpoint ?? null), 409)
    }
    if (action === 'finish') run("UPDATE picks SET stage='past',closedAt=? WHERE id=?", now(), pick)
    else if (action === 'checkpoint')
      run('INSERT OR REPLACE INTO checkpoints VALUES(?,?,?)', pick, user, point(body.checkpoint))
    else if (action === 'discuss') {
      check(point(body.checkpoint) <= progress(pick, user), 403)
      const message = text(body.body, 4000)
      passFilter(process.env, message)
      run(
        'INSERT INTO posts(pick,user,author,body,checkpoint,postedAt) VALUES(?,?,?,?,?,?)',
        pick,
        user,
        username,
        message,
        body.checkpoint,
        now(),
      )
    } else if (action === 'remove-post') {
      check(
        run(
          'DELETE FROM posts WHERE pick=? AND id=? AND checkpoint<=? AND (user=? OR ?)',
          pick,
          integer(body.messageId),
          progress(pick, user),
          user,
          +club.host,
        ).changes,
        404,
      )
    } else if (action === 'meeting') {
      const startsAt = timestamp(body.startsAt)
      check(startsAt > now())
      run(
        `INSERT INTO meetings(pick,startsAt,checkpoint) VALUES(?,?,?)
        ON CONFLICT(pick) DO UPDATE SET startsAt=excluded.startsAt,checkpoint=excluded.checkpoint`,
        pick,
        startsAt,
        point(body.checkpoint),
      )
    } else if (action === 'cancel' || action === 'attend') {
      const meeting = integer(body.meetingId)
      check(get('SELECT 1 FROM meetings WHERE id=? AND pick=?', meeting, pick), 409)
      if (action === 'cancel') {
        run('DELETE FROM attendance WHERE meeting=?', meeting)
        run('DELETE FROM meetings WHERE id=?', meeting)
      } else {
        check(typeof body.attending === 'boolean')
        if (body.attending) run('INSERT OR IGNORE INTO attendance VALUES(?,?)', meeting, user)
        else run('DELETE FROM attendance WHERE meeting=? AND user=?', meeting, user)
      }
    } else check(false, 404)
  }
  return { agenda, browse, change }
}
