import type { ClubAgenda } from "./club";
import type { CurrentlyReadingBook, ReadingGoalWidgetData } from "./dashboard";

export const ENVE_LIBRARY = { product: "Enve Library", apiVersion: 1 } as const;
export const ENVE_FEATURES = [
  "native-sessions",
  "hearth-v1",
  "clubs",
  "book-journal",
  "yearly-reading-goals",
  "listening-v1",
  "m4b-export",
  "discover-v1",
  "tag-search-v1",
  "queue-v1",
  "player-api-v1",
  "position-batch-v1",
  "player-statistics-v1",
  "bookmark-notes-v1",
] as const;

export interface EnveFilePosition {
  fileId: number;
  percentage: number;
  cfi: string | null;
  pageNumber: number | null;
  positionSeconds: number | null;
  mediaOverlaySectionIndex: number | null;
  mediaOverlayFragment: string | null;
  narrationUpdatedAt: string | null;
  narrationPercentage: number | null;
  updatedAt: string;
  textUpdatedAt: string | null;
}

export interface EnveBookPositions {
  positions: EnveFilePosition[];
  audioFile: { id: number; format: string } | null;
  audioPosition: {
    currentFileId: number;
    assetId: string;
    globalPositionMs: number | null;
    totalDurationMs: number | null;
    positionSeconds: number;
    percentage: number;
    updatedAt: string;
    revision: number;
    operationId: string | null;
    manifestRevision: string | null;
  } | null;
}

export type EnveResumeBook = CurrentlyReadingBook & EnveBookPositions;

export const ENVE_POSITION_BATCH_LIMIT = 50;

export type EnvePositionResult =
  | { bookId: number; status: "unavailable" }
  | (EnveBookPositions & {
      bookId: number;
      canonicalBookId: number;
      status: "available";
      resets: EnveResumeReset[];
    });

export interface EnvePositionBatch {
  books: EnvePositionResult[];
}

export interface EnveResumeReset {
  bookId: number;
  fileIds: number[];
  kind: "text" | "audio";
  resetAt: string;
}

export interface EnveHearth {
  currentlyReading: { books: EnveResumeBook[]; resets?: EnveResumeReset[] } | null;
  readingGoal: ReadingGoalWidgetData | null;
  agenda: ClubAgenda[] | null;
}

export interface ListeningBook {
  bookId: number;
  title: string;
  authors: string[];
  narrators: string[];
  hasCover: boolean;
  fileId: number;
  format: string;
  tracks: number;
  durationMs: number | null;
  progress: {
    percentage: number;
    positionMs: number | null;
    capturedAt: string;
    chapter: string | null;
    chapterStartMs: number | null;
    chapterEndMs: number | null;
  } | null;
}

export interface EnveListening {
  listening: ListeningBook[];
  saved: ListeningBook[];
  recent: ListeningBook[];
  days: { day: string; seconds: number }[];
}
