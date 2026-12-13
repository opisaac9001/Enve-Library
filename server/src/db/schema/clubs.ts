import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, primaryKey, serial, timestamp, unique, uniqueIndex, varchar } from 'drizzle-orm/pg-core';
import { users } from './auth';
import { books } from './books';

export const clubs = pgTable(
  'clubs',
  {
    id: serial('id').primaryKey(),
    ownerId: integer('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    invitation: varchar('invitation', { length: 64 }).unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  (t) => [index('clubs_owner_idx').on(t.ownerId)],
);

export const clubMembers = pgTable(
  'club_members',
  {
    clubId: integer('club_id')
      .notNull()
      .references(() => clubs.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.clubId, t.userId] }), index('club_members_user_idx').on(t.userId)],
);

export const clubPicks = pgTable(
  'club_picks',
  {
    id: serial('id').primaryKey(),
    clubId: integer('club_id')
      .notNull()
      .references(() => clubs.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    phase: varchar('phase', { length: 12 }).$type<'ballot' | 'reading' | 'past'>().notNull().default('ballot'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    finishBy: timestamp('finish_by', { withTimezone: true }),
  },
  (t) => [
    unique('club_pick_pair').on(t.clubId, t.id),
    uniqueIndex('club_active_pick')
      .on(t.clubId)
      .where(sql`${t.phase} = 'reading'`),
    uniqueIndex('club_live_book')
      .on(t.clubId, t.bookId)
      .where(sql`${t.phase} <> 'past'`),
    index('club_archive_idx').on(t.clubId, t.phase, t.id),
    index('club_pick_book_idx').on(t.bookId),
  ],
);

export const clubVotes = pgTable(
  'club_votes',
  {
    clubId: integer('club_id').notNull(),
    pickId: integer('pick_id').notNull(),
    userId: integer('user_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.clubId, t.userId] }),
    foreignKey({ columns: [t.clubId, t.pickId], foreignColumns: [clubPicks.clubId, clubPicks.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.clubId, t.userId], foreignColumns: [clubMembers.clubId, clubMembers.userId] }).onDelete('cascade'),
  ],
);

export const clubMessages = pgTable(
  'club_messages',
  {
    id: serial('id').primaryKey(),
    pickId: integer('pick_id')
      .notNull()
      .references(() => clubPicks.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    checkpoint: integer('checkpoint').notNull(),
    body: varchar('body', { length: 2000 }).notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('club_messages_thread_idx').on(t.pickId, t.checkpoint, t.id),
    index('club_messages_user_idx').on(t.userId),
    check('club_message_checkpoint', sql`${t.checkpoint} in (0,25,50,75,100)`),
  ],
);

export const clubMeetings = pgTable(
  'club_meetings',
  {
    id: serial('id').primaryKey(),
    clubId: integer('club_id').notNull(),
    pickId: integer('pick_id').notNull().unique(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    checkpoint: integer('checkpoint').notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.clubId, t.pickId], foreignColumns: [clubPicks.clubId, clubPicks.id] }).onDelete('cascade'),
    unique('club_meeting_pair').on(t.clubId, t.id),
    check('club_meeting_checkpoint', sql`${t.checkpoint} in (0,25,50,75,100)`),
  ],
);

export const clubAttendees = pgTable(
  'club_attendees',
  {
    meetingId: integer('meeting_id').notNull(),
    clubId: integer('club_id').notNull(),
    userId: integer('user_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.meetingId, t.userId] }),
    foreignKey({ columns: [t.clubId, t.meetingId], foreignColumns: [clubMeetings.clubId, clubMeetings.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.clubId, t.userId], foreignColumns: [clubMembers.clubId, clubMembers.userId] }).onDelete('cascade'),
  ],
);

export const clubCheckpoints = pgTable(
  'club_checkpoints',
  {
    pickId: integer('pick_id').notNull(),
    clubId: integer('club_id').notNull(),
    userId: integer('user_id').notNull(),
    checkpoint: integer('checkpoint').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.pickId, t.userId] }),
    foreignKey({ columns: [t.clubId, t.pickId], foreignColumns: [clubPicks.clubId, clubPicks.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.clubId, t.userId], foreignColumns: [clubMembers.clubId, clubMembers.userId] }).onDelete('cascade'),
    check('club_private_checkpoint', sql`${t.checkpoint} in (25,50,75,100)`),
  ],
);
