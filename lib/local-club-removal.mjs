import { createHash } from 'node:crypto'
import { check, integer } from './common.mjs'

export function reviewClubRemoval(db, user) {
  const memberships = db.prepare(`SELECT c.id,c.name,c.owner FROM clubs c
    JOIN members m ON m.club=c.id WHERE m.user=? ORDER BY c.id`).all(user)
  const readers = db.prepare(`SELECT a.id,a.username FROM members m JOIN local_accounts a ON a.id=m.user
    WHERE m.club=? AND m.user<>? ORDER BY m.user`)
  const discussion = db.prepare(`SELECT count(*) AS posts,max(t.id) AS latest
    FROM picks p JOIN posts t ON t.pick=p.id WHERE p.club=?`)
  const schedule = db.prepare(`SELECT p.id,p.stage,p.finishBy,m.id AS meeting,m.startsAt,m.checkpoint
    FROM picks p LEFT JOIN meetings m ON p.id=m.pick WHERE p.club=? ORDER BY p.id`)
  const hash = createHash('sha256').update(JSON.stringify([user, memberships]))
  const hosted = []
  for (const { id, name, owner } of memberships) {
    if (owner !== user) continue
    const successors = []
    let readerCount = 1
    for (const reader of readers.iterate(id, user)) {
      hash.update(JSON.stringify(reader))
      if (successors.length < 25) successors.push(reader)
      readerCount++
    }
    const thread = discussion.get(id)
    if (readerCount === 1) {
      hash.update(JSON.stringify(thread))
      for (const pick of schedule.iterate(id)) hash.update(JSON.stringify(pick))
    }
    hosted.push({ id, name, readerCount, successors, more: readerCount - 1 > successors.length, posts: thread.posts })
  }
  return { revision: hash.digest('hex'), memberships: memberships.length, hosted }
}

export function closeClub(db, id) {
  db.prepare(`DELETE FROM attendance WHERE meeting IN (
    SELECT m.id FROM meetings m JOIN picks p ON p.id=m.pick WHERE p.club=?)`).run(id)
  for (const table of ['meetings', 'votes', 'checkpoints', 'posts'])
    db.prepare('DELETE FROM ' + table + ' WHERE pick IN (SELECT id FROM picks WHERE club=?)').run(id)
  db.prepare('DELETE FROM picks WHERE club=?').run(id)
  db.prepare('DELETE FROM members WHERE club=?').run(id)
  db.prepare('DELETE FROM clubs WHERE id=?').run(id)
}

export function removeClubMemberships(db, user, review) {
  const current = reviewClubRemoval(db, user)
  if (current.memberships || review !== undefined) {
    check(review?.revision === current.revision, 409, 'Review current club memberships before removing this account.')
    check(Array.isArray(review.decisions) && review.decisions.length === current.hosted.length,
      400, 'Choose what happens to every hosted club.')
    for (const club of current.hosted) {
      const choice = review.decisions.find(item => item?.id === club.id)
      check(choice && Object.keys(choice).length === 2, 400, 'Choose one action for each hosted club.')
      if (club.readerCount === 1) {
        check(choice.close === true, 400, 'Confirm closure of the last reader’s club.')
        closeClub(db, club.id)
        continue
      }
      check(choice.userId !== undefined || typeof choice.username === 'string', 400, 'Choose the next host.')
      const successor = choice.userId !== undefined ? integer(choice.userId)
        : db.prepare('SELECT id FROM local_accounts WHERE username=?').get(choice.username)?.id
      check(successor && successor !== user && db.prepare(`SELECT 1 FROM members m
        JOIN local_accounts a ON m.user=a.id WHERE m.club=? AND m.user=?`).get(club.id, successor),
        409, 'The next host must be another member of this club.')
      db.prepare('UPDATE clubs SET owner=?,invite=NULL,expires=NULL WHERE id=?').run(successor, club.id)
    }
  }
  for (const table of ['members', 'votes', 'attendance', 'checkpoints'])
    db.prepare('DELETE FROM ' + table + ' WHERE user=?').run(user)
  db.prepare("UPDATE posts SET user=NULL,author='Former reader' WHERE user=?").run(user)
}
