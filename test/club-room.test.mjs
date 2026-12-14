import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { fixture, password, epub, managedEdition } from './standalone-fixture.mjs'

async function setup(t) {
  const env = await fixture(t)
  const { start, login, url, api } = env
  await start({ username: 'host', password })
  const host = await login('host')
  const send = (token, path, body, status = 200) => api(path, { token, method: 'POST', body, status })
  const account = await send(host, 'enve/admin/accounts', {
    username: 'reader', password, libraryIds: [1], email: 'reader@example.invalid', permissions: {},
  }, 201)
  const reader = await login('reader')
  const upload = await fetch(url() + 'enve/uploads?libraryId=1&pathId=1&filename=Almanac.epub', {
    method: 'POST', headers: { Authorization: 'Bearer ' + host, 'Content-Type': 'application/octet-stream' }, body: epub,
  })
  assert.equal(upload.status, 201)
  const { bookId } = await upload.json()
  const { id } = await send(host, 'clubs', { name: 'The Coast' })
  const path = 'clubs/' + id
  const get = (token, suffix = '', status = 200) => api(path + suffix, { token, status })
  const post = (token, action, body = {}, status = 204) => send(token, path + '/' + action, body, status)
  const invitation = await post(host, 'invite', {}, 200)
  await send(reader, 'clubs/join', invitation)
  await post(reader, 'nominate', { bookId })
  const pickId = (await get(reader)).ballot[0].id
  const finishBy = new Date(Date.now() + 604800000).toISOString()
  await post(host, 'start', { pickId, finishBy, expectedCurrentPickId: null })
  return { ...env, host, reader, account, get, post, send, pickId, bookId, finishBy }
}

test('club scheduling checks the reviewed meeting and host transfer retires existing invitations', async t => {
  const { host, reader, get, post, send, api, account, pickId, finishBy } = await setup(t)
  const startsAt = new Date(Date.now() + 86400000).toISOString()
  const plan = { pickId, startsAt, checkpoint: 50, expectedMeetingId: null, expectedStartsAt: null }
  await post(reader, 'meeting', plan, 403)
  await post(host, 'meeting', plan)
  await post(host, 'meeting', plan, 409)
  const { meeting } = (await get(reader)).current
  const reviewed = { pickId, meetingId: meeting.id, expectedStartsAt: startsAt }
  await post(reader, 'attend', { ...reviewed, attending: true })
  assert.equal((await get(host)).current.meeting.going, 1)
  assert.equal((await api('clubs/agenda', { token: reader }))[0].finishBy, finishBy)
  const later = new Date(Date.now() + 172800000).toISOString()
  await post(host, 'meeting', { ...plan, expectedMeetingId: meeting.id, expectedStartsAt: startsAt, startsAt: later })
  await post(reader, 'attend', { ...reviewed, attending: false }, 409)
  await post(host, 'cancel', reviewed, 409)
  await post(reader, 'cancel', { ...reviewed, expectedStartsAt: later }, 403)
  await post(host, 'cancel', { ...reviewed, expectedStartsAt: later })
  assert.equal((await get(reader)).current.meeting, null)
  await post(host, 'leave', {}, 409)
  await get(reader, '/members', 403)
  const unused = await post(host, 'invite', {}, 200)
  assert.equal((await get(reader)).invitationExpiresAt, undefined)
  assert.equal((await get(host)).invitationExpiresAt, unused.expiresAt)
  await post(reader, 'revoke-invite', { expiresAt: unused.expiresAt }, 403)
  await post(host, 'revoke-invite', { expiresAt: unused.expiresAt - 1 }, 409)
  await post(host, 'revoke-invite', { expiresAt: unused.expiresAt })
  await send(reader, 'clubs/join', { code: unused.code }, 404)
  const invitation = await post(host, 'invite', {}, 200)
  const { members } = await get(host, '/members')
  assert.equal(members[0].id, account.id)
  await post(host, 'transfer', { userId: members[0].id })
  assert.equal((await get(reader)).host, true)
  await post(host, 'finish', { pickId }, 403)
  await post(host, 'leave')
  await get(host, '', 404)
  await send(host, 'clubs/join', invitation, 404)
  assert.equal((await get(reader)).readers, 1)
  assert.deepEqual(await api('clubs/agenda', { token: host }), [])
})

test('archived posts respect checkpoints, library revocation and pagination after restart', async t => {
  const { host, reader, get, post, api, account, send, pickId, start, stop } = await setup(t)
  const path = '/reads/' + pickId + '/posts?checkpoint='
  await post(host, 'checkpoint', { pickId, checkpoint: 50 })
  await post(host, 'discuss', { pickId, checkpoint: 50, body: 'The solution' })
  await post(reader, 'checkpoint', { pickId, checkpoint: 25, expectedProgress: 0 })
  await post(reader, 'checkpoint', { pickId, checkpoint: 50, expectedProgress: 0 }, 409)
  await post(reader, 'discuss', { pickId, checkpoint: 0, body: 'A draft', expectedProgress: 0 }, 409)
  await get(reader, path + 50, 403)
  for (let i = 0; i < 28; i++)
    await post(reader, 'discuss', { pickId, checkpoint: 25, body: 'Chapter ' + i })
  const first = (await get(reader)).current
  assert.deepEqual(first.olderCheckpoints, [25])
  assert.equal(first.posts.length, 25)
  assert.ok(first.posts.every(entry => entry.mine))
  const messageId = first.posts[0].id
  await post(host, 'checkpoint', { pickId, checkpoint: 0 })
  await post(host, 'remove-post', { pickId, messageId }, 404)
  await post(host, 'checkpoint', { pickId, checkpoint: 25 })
  await post(host, 'remove-post', { pickId, messageId })
  await post(host, 'finish', { pickId })
  await post(reader, 'discuss', { pickId, checkpoint: 25, body: 'Late' }, 409)
  await stop()
  await start({})
  const archive = '/archive/' + pickId
  const saved = await get(reader, archive)
  assert.equal(saved.progress, 25)
  assert.equal(saved.posts[0].body, 'Chapter 26')
  const older = await get(reader, path + '25&before=' + saved.posts.at(-1).id)
  assert.deepEqual(older.posts.map(entry => entry.body), ['Chapter 1', 'Chapter 0'])
  await get(reader, path + 50, 403)
  const other = await send(host, 'enve/admin/libraries', { name: 'Other' }, 201)
  await api('enve/admin/accounts/' + account.id, { token: host, method: 'PATCH',
    body: { revision: account.revision, libraryIds: [other.id] } })
  assert.deepEqual((await get(reader, '/archive')).picks, [])
  await get(reader, archive, 404)
  await get(reader, path + 25, 404)
  assert.equal((await get(host, archive)).title, 'Coastal Almanac')
})

test('leaving and rejoining clears manual checkpoints without deleting published discussion', async t => {
  const { host, reader, post, get, send, pickId } = await setup(t)
  await post(reader, 'checkpoint', { pickId, checkpoint: 75 })
  await post(reader, 'discuss', { pickId, checkpoint: 75, body: 'The return' })
  await post(host, 'checkpoint', { pickId, checkpoint: 75 })
  await post(reader, 'leave')
  await send(reader, 'clubs/join', await post(host, 'invite', {}, 200))
  const room = await get(reader)
  assert.equal(room.current.progress, 0)
  assert.deepEqual(room.current.posts, [])
  await get(reader, '/reads/' + pickId + '/posts?checkpoint=75', 403)
  assert.equal((await get(host)).current.posts[0].body, 'The return')
})

async function removalSetup(t) {
  const env = await setup(t)
  const { host, reader, api, account, send } = env
  const base = 'enve/admin/accounts/' + account.id
  const review = (token = host, status = 200) => api(base + '/club-review', { token, status })
  const remove = (snapshot, decisions, status = 200, token = host) =>
    send(token, base + '/remove', {
      username: account.username, revision: account.revision,
      ...(snapshot && { clubReview: { revision: snapshot.revision, decisions } }),
    }, status)
  await review(reader, 403)
  assert.ok((await api('enve')).features.includes('club-account-removal-v1'))
  return { ...env, review, remove }
}

test('member removal clears votes, attendance and access while preserving other readers and published posts', async t => {
  const { host, reader, post, get, api, review, remove, pickId, login, url, start, stop } = await removalSetup(t)
  const bookId = await managedEdition(url(), host, 'Sequel.pdf', Buffer.from('%PDF-1.4\n%%EOF'))
  await post(host, 'nominate', { bookId })
  const ballot = (await get(host)).ballot[0]
  await post(reader, 'vote', { pickId: ballot.id })
  await post(host, 'vote', { pickId: ballot.id })
  await post(host, 'meeting', { pickId, startsAt: new Date(Date.now() + 86400000).toISOString(), checkpoint: 25 })
  const meetingId = (await get(host)).current.meeting.id
  for (const token of [host, reader]) {
    await post(token, 'attend', { pickId, meetingId, attending: true })
    await post(token, 'checkpoint', { pickId, checkpoint: 25 })
  }
  await post(reader, 'discuss', { pickId, checkpoint: 25, body: 'The light was blue' })
  const snapshot = await review()
  assert.equal(snapshot.memberships, 1)
  assert.deepEqual(snapshot.hosted, [])
  assert.equal(JSON.stringify(snapshot).includes('blue'), false)
  await remove(null, [], 409)
  await remove(snapshot, [], 403, reader)
  await remove(snapshot, [])
  await api('auth/me', { token: reader, status: 401 })
  await review(host, 404)
  await stop()
  await start()
  const admin = await login('host')
  const room = await get(admin)
  assert.equal(room.readers, 1)
  assert.equal(room.ballot[0].votes, 1)
  assert.equal(room.current.meeting.going, 1)
  assert.equal(room.current.progress, 25)
  assert.equal(room.current.posts[0].author, 'Former reader')
  assert.equal(room.current.posts[0].mine, false)
  assert.equal(room.current.posts[0].body, 'The light was blue')
})

test('host removal requires a current member, rejects stale or partial decisions and retires invites', async t => {
  const { host, reader, post, get, send, review, remove, account, bookId } = await removalSetup(t)
  const { id } = await get(host)
  const sole = await send(reader, 'clubs', { name: 'Private reads' })
  const solo = (action, body, status = 204) => send(reader, 'clubs/' + sole.id + '/' + action, body, status)
  await solo('nominate', { bookId })
  const before = await review()
  await post(host, 'transfer', { userId: account.id })
  const invitation = await post(reader, 'invite', {}, 200)
  await remove(before, [{ id: sole.id, close: true }], 409)
  const current = await review()
  const [shared, single] = current.hosted
  assert.equal(shared.readerCount, 2)
  assert.equal(single.readerCount, 1)
  assert.deepEqual(single.successors, [])
  const [successor] = shared.successors
  assert.equal(successor.username, 'host')
  const transfer = { id, userId: successor.id }
  const close = { id: sole.id, close: true }
  await remove(current, [transfer], 400)
  await remove(current, [transfer, transfer], 400)
  await remove(current, [transfer, { id: sole.id, close: false }], 400)
  await remove(current, [close, { id, close: true }], 400)
  await remove(current, [close, { id, userId: account.id }], 409)
  await remove(current, [close, { id, username: 'unknown' }], 409)
  assert.equal((await get(reader)).host, true)
  assert.equal((await get(reader)).invitationExpiresAt, invitation.expiresAt)
  await remove(current, [close, transfer])
  assert.equal((await get(host)).host, true)
  assert.equal((await get(host)).readers, 1)
  await send(host, 'clubs/join', invitation, 404)
})

test('two admins cannot close a club after a new post, join or competing handover', async t => {
  const { host, reader, post, get, send, login, review, remove, api, account, pickId, url } = await removalSetup(t)
  const second = await send(host, 'enve/admin/accounts', {
    username: 'manager', password, libraryIds: [1], email: 'manager@example.invalid', admin: true,
  }, 201)
  const manager = await login('manager')
  const { id } = await get(host)
  await post(host, 'transfer', { userId: account.id })
  await post(host, 'leave')
  const solo = await review()
  const close = [{ id, close: true }]
  await post(reader, 'discuss', { pickId, body: 'Unreviewed post', checkpoint: 0 })
  await remove(solo, close, 409)
  const changed = await review()
  assert.equal(changed.hosted[0].posts, 1)
  assert.equal(JSON.stringify(changed).includes('Unreviewed post'), false)
  await send(manager, 'clubs/join', await post(reader, 'invite', {}, 200))
  await remove(changed, close, 409)
  const snapshot = await review()
  const responses = await Promise.all([host, manager].map(token =>
    fetch(new URL('enve/admin/accounts/' + account.id + '/remove', url()), {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: account.username, revision: account.revision,
        clubReview: { revision: snapshot.revision, decisions: [{ id, username: second.username }] } }),
    })))
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 404])
  for (const res of responses) await res.arrayBuffer()
  assert.equal((await get(manager)).host, true)
  assert.equal((await get(manager)).current.posts[0].author, 'Former reader')
  await api('auth/me', { token: reader, status: 401 })
})


test('explicit sole-reader closure clears every linked row and never reuses the old club or read', async t => {
  const { host, reader, post, get, send, review, remove, account, pickId, bookId, data, api } = await removalSetup(t)
  const { id } = await get(host)
  await post(host, 'transfer', { userId: account.id })
  await post(host, 'leave')
  await post(reader, 'meeting', { pickId, startsAt: new Date(Date.now() + 86400000).toISOString(), checkpoint: 0 })
  await post(reader, 'attend', { pickId, meetingId: (await get(reader)).current.meeting.id, attending: true })
  await post(reader, 'checkpoint', { pickId, checkpoint: 75 })
  await post(reader, 'discuss', { pickId, body: 'Chapter five', checkpoint: 75 })
  await post(reader, 'finish', { pickId })
  await post(reader, 'nominate', { bookId })
  const ballotId = (await get(reader)).ballot[0].id
  await post(reader, 'vote', { pickId: ballotId })
  await remove(await review(), [{ id, close: true }])
  const db = new DatabaseSync(join(data, 'native.sqlite'), { readOnly: true })
  try {
    for (const table of ['clubs', 'members', 'picks', 'meetings', 'attendance', 'votes', 'posts', 'checkpoints'])
      assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, 0, table)
  } finally {
    db.close()
  }
  const next = await send(host, 'clubs', { name: 'The Coast' })
  assert.ok(next.id > id)
  await send(host, 'clubs/' + next.id + '/nominate', { bookId }, 204)
  assert.ok((await api('clubs/' + next.id, { token: host })).ballot[0].id > ballotId)
  await get(host, '', 404)
})

test('large club reviews cap successor disclosure and catch changes beyond the first page', async t => {
  const { host, reader, post, get, account, data, review, remove, login } = await removalSetup(t)
  const { id } = await get(host)
  await post(host, 'transfer', { userId: account.id })
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  try {
    const add = db.prepare('INSERT INTO local_accounts(username,name,password) SELECT ?,?,password FROM local_accounts WHERE id=?')
    const joinClub = db.prepare('INSERT INTO members VALUES(?,?,?)')
    for (let n = 1; n <= 26; n++) {
      const name = 'reader' + n
      joinClub.run(id, add.run(name, name, account.id).lastInsertRowid, name)
    }
  } finally {
    db.close()
  }
  const first = await review()
  assert.equal(first.hosted[0].more, true)
  assert.equal(first.hosted[0].successors.length, 25)
  assert.equal(first.hosted[0].readerCount, 28)
  assert.equal(first.accountRevision, account.revision)
  await post(await login('reader25'), 'leave')
  const decision = [{ id, username: 'reader26' }]
  await remove(first, decision, 409)
  assert.ok((await get(reader)).host)
  await remove(await review(), decision)
  assert.ok((await get(await login('reader26'))).host)
})

test('host-only club list transfers current and past titles, skips an unmatched ballot entry, leaves people and conversations behind', async t => {
  const { host, reader, get, post, pickId, finishBy, url } = await setup(t)
  const startsAt = new Date(Date.now() + 86400000).toISOString()
  await post(host, 'meeting', { pickId, startsAt, checkpoint: 75 })
  const { meeting } = (await get(host)).current
  await post(reader, 'attend', { pickId, meetingId: meeting.id, attending: true })
  await post(reader, 'discuss', { pickId, checkpoint: 0, body: 'Private discussion' })
  await post(host, 'checkpoint', { pickId, checkpoint: 50 })
  const ballot = await managedEdition(url(), host, 'Coast.pdf', Buffer.from('%PDF-1.5\ncoast\n%%EOF'))
  await post(host, 'nominate', { bookId: ballot })
  await post(reader, 'vote', { pickId: (await get(host)).ballot[0].id })
  await get(reader, '/reading-list', 403)
  const document = await get(host, '/reading-list')
  assert.deepEqual(document.items.map(item => item.stage), ['reading', 'ballot'])
  assert.deepEqual(document.items[0].meeting, { startsAt, checkpoint: 75 })
  assert.equal(document.items[0].finishBy, finishBy)
  assert.doesNotMatch(JSON.stringify(document), /Private discussion|reader|host|votes|attend|invite|bookId|fileName|rating|progress/i)

  const dest = await setup(t)
  const initial = await dest.api('clubs', { token: dest.reader })
  const archive = { ...document.items[0], stage: 'past', closedAt: '2025-04-02T10:10:00.000Z' }
  const request = { libraryId: 1, document: { ...document, items: [...document.items, archive] } }
  const call = (action, body, status = 200, token = dest.reader) => dest.send(token, 'enve/club-import/' + action, body, status)
  const preview = await call('preview', request)
  assert.equal(preview.items[0].status, 'review')
  assert.equal(preview.items[1].status, 'unmatched')
  assert.equal(preview.items[2].status, 'review')
  assert.deepEqual(await dest.api('clubs', { token: dest.reader }), initial)
  const choices = [0, 2].map(row => ({ row, bookId: dest.bookId }))
  const apply = { ...request, revision: preview.revision, choices }
  await call('apply', apply, 409, dest.host)
  await call('apply', { ...apply, choices: [{ row: 0, bookId: 200 }] }, 400)
  await call('apply', { ...apply, choices: [choices[0], choices[0]] }, 400)
  const { id } = await call('apply', apply)
  await call('apply', apply, 409)
  const path = 'clubs/' + id
  const room = await dest.api(path, { token: dest.reader })
  assert.equal(room.host, true)
  assert.equal(room.readers, 1)
  assert.equal(room.invitationExpiresAt, null)
  assert.equal(room.current.finishBy, finishBy)
  assert.equal(room.current.meeting.startsAt, startsAt)
  assert.equal(room.current.meeting.going, 0)
  assert.equal(room.current.progress, 0)
  assert.deepEqual(room.current.posts, [])
  assert.deepEqual(room.ballot, [])
  assert.equal((await dest.api(path + '/archive', { token: dest.reader })).picks[0].closedAt, archive.closedAt)
  await dest.api(path, { token: dest.host, status: 404 })
  const invitation = await dest.send(dest.reader, path + '/invite', {})
  await dest.send(dest.host, 'clubs/join', invitation)
  assert.equal((await dest.api(path, { token: dest.host })).readers, 2)
  assert.equal((await get(host)).current.posts[0].body, 'Private discussion')
})

test('club list imports reject stale editions, invalid stages and unavailable destination libraries', async t => {
  const { api, get, send, reader, host, bookId, account } = await setup(t)
  const document = await get(host, '/reading-list')
  const request = { libraryId: 1, document }
  const preview = (body, status) => send(reader, 'enve/club-import/preview', body, status)
  const pick = document.items[0]
  await preview({ ...request, libraryId: 2 }, 404)
  await preview({ ...request, document: { ...document, items: [pick, pick] } }, 400)
  await preview({ ...request, document: { ...document, items: [{ ...pick, stage: 'other' }] } }, 400)
  await preview({ ...request, document: { ...document, items: Array(50).fill({ ...pick, stage: 'ballot' }) } }, 400)
  const { revision } = await preview(request)
  const apply = (input, status) => send(reader, 'enve/club-import/apply', input, status)
  const input = { ...request, revision, choices: [{ row: 0, bookId }] }
  await apply({ ...input, document: { ...document, name: 'Different club' } }, 409)
  await api('books/' + bookId + '/metadata', { token: host, method: 'PATCH', body: { title: 'New title' } })
  await apply(input, 409)
  const other = await send(host, 'enve/admin/libraries', { name: 'Other' }, 201)
  await api('enve/admin/accounts/' + account.id, { token: host, method: 'PATCH',
    body: { revision: account.revision, libraryIds: [other.id] } })
  await apply(input, 404)
  assert.equal((await api('clubs', { token: reader })).length, 1)
})

test('club export skips hidden titles and caps earlier reads without disclosing reader data', async t => {
  const { host, reader, get, post, account, data, bookId } = await setup(t)
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  t.after(() => db.close())
  const past = db.prepare("INSERT INTO picks(club,book,stage,closedAt) VALUES(1,?,'past',?)")
  for (let i = 0; i < 205; i++) past.run(bookId, new Date(1700000000000 + i).toISOString())
  const list = await get(host, '/reading-list')
  assert.equal(list.items.length, 201)
  assert.equal(list.omitted, 5)
  await post(host, 'transfer', { userId: account.id })
  await get(host, '/reading-list', 403)
  db.prepare('DELETE FROM local_account_libraries WHERE account=?').run(account.id)
  const hidden = await get(reader, '/reading-list')
  assert.equal(hidden.omitted, 206)
  assert.deepEqual(hidden.items, [])
})

test('club list ballot imports start without votes, enforce unique active picks and resist replay after restart', async t => {
  const { host, reader, post, send, api, get, start, stop, login, bookId, pickId } = await setup(t)
  await post(host, 'finish', { pickId })
  await post(host, 'nominate', { bookId })
  await post(reader, 'vote', { pickId: (await get(host)).ballot[0].id })
  const document = await get(host, '/reading-list')
  const selection = { libraryId: 1, document }
  const preview = input => send(reader, 'enve/club-import/preview', input)
  const review = await preview(selection)
  assert.deepEqual(review.items.map(row => row.stage), ['ballot', 'past'])
  const choices = review.items.map(item => ({ row: item.row, bookId }))
  const duplicate = { ...selection, document: { ...document, items: [document.items[0], document.items[0]] } }
  const attempt = await preview(duplicate)
  const route = 'enve/club-import/apply'
  await send(reader, route, { ...duplicate, revision: attempt.revision, choices }, 400)
  const body = { ...selection, revision: review.revision, choices }
  const { id } = await send(reader, route, body)
  const copy = await api('clubs/' + id, { token: reader })
  assert.equal(copy.ballot.length, 1)
  assert.equal(copy.ballot[0].votes, 0)
  assert.equal((await get(host)).ballot[0].votes, 1)
  await stop()
  await start()
  const token = await login('reader')
  await send(token, route, body, 409)
  assert.equal((await api('clubs', { token })).length, 2)
})
