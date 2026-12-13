import { index, integer, pgTable, primaryKey } from 'drizzle-orm/pg-core';

import { users } from './auth';
import { books } from './books';

export const readingQueue = pgTable(
  'reading_queue',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.bookId] }), index('reading_queue_book_id_idx').on(t.bookId)],
);
