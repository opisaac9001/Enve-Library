import { SQL, sql } from 'drizzle-orm';

export function letterJumpBucketExpr(column: SQL): SQL<string | null> {
  // A database with C collation otherwise restricts case conversion and [:alpha:] to ASCII.
  const value = sql<string>`COALESCE(${column}, '') COLLATE pg_catalog."pg_c_utf8"`;
  const folded = sql<string>`upper(substr(btrim(public.bookorbit_unaccent(${value})), 1, 1))`;
  const initial = sql<string>`upper(substr(btrim(${value}), 1, 1))`;
  return sql<string | null>`
    CASE
      WHEN btrim(${value}) = '' THEN NULL
      WHEN ${folded} ~ '^[A-Z]$' THEN ${folded}
      WHEN ${initial} ~ '^[[:alpha:]]$' THEN ${initial}
      ELSE '#'
    END`;
}
