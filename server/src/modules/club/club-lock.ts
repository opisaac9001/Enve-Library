import { ConflictException, ForbiddenException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../../db/schema';
import { clubs } from '../../db/schema';

export async function lockClub(tx: Pick<NodePgDatabase<typeof schema>, 'select'>, clubId: number, hostId?: number) {
  const [club] = await tx.select({ ownerId: clubs.ownerId }).from(clubs).where(eq(clubs.id, clubId)).for('update');
  if (!club) throw new ConflictException('The club has changed.');
  if (hostId !== undefined && club.ownerId !== hostId) throw new ForbiddenException('Host only.');
  return club;
}
