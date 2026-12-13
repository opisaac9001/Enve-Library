import type { EnveDiscoveryBook } from "./discovery";

export const ENVE_QUEUE_LIMIT = 100;
export type EnveQueueBook = EnveDiscoveryBook;

export interface EnveQueue {
  books: EnveQueueBook[];
}

export interface EnveQueueMove {
  beforeBookId: number | null;
}
