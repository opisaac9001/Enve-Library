import { formatKeyRank, isAudioFormat, isOptInReaderFormat, normalizeFormatPriority, READER_OPENABLE_FORMATS } from '@bookorbit/types';

export const READABLE_FORMATS = [...READER_OPENABLE_FORMATS].filter((format) => !isAudioFormat(format) && !isOptInReaderFormat(format));

export type ResumeModeFile = {
  id: number;
  format: string | null;
  mediaOverlayAvailable: boolean;
};

export type ResumeModes = {
  readFileId: number | null;
  readFileFormat: string | null;
  readAlongFileId: number | null;
  hasAudio: boolean;
};

function isReadable(format: string | null): boolean {
  return READABLE_FORMATS.includes((format ?? '').toLowerCase());
}

function isOverlay(file: ResumeModeFile): boolean {
  return file.mediaOverlayAvailable && file.format?.toLowerCase() === 'epub';
}

export function resolveResumeModes(
  files: ResumeModeFile[],
  primaryFileId: number | null,
  formatPriority?: readonly string[] | null,
  lastReadFileId?: number | null,
): ResumeModes {
  const primary = files.find((file) => file.id === primaryFileId);
  const lastRead = files.find((file) => file.id === lastReadFileId && isReadable(file.format));
  const priority = normalizeFormatPriority(formatPriority);
  const rank = (file: ResumeModeFile) => formatKeyRank((file.format ?? '').toLowerCase(), priority);

  // Keep a resumed file exact. For a new start, give plain and narrated copies separate actions.
  const plainSibling =
    primary && isOverlay(primary) ? files.find((file) => file.format?.toLowerCase() === 'epub' && !file.mediaOverlayAvailable) : null;
  const readFile =
    lastRead ??
    plainSibling ??
    (primary && isReadable(primary.format)
      ? primary
      : files.filter((file) => isReadable(file.format)).sort((a, b) => rank(a) - rank(b) || Number(isOverlay(a)) - Number(isOverlay(b)))[0]);

  const readAlongFile = lastRead && isOverlay(lastRead) ? lastRead : primary && isOverlay(primary) ? primary : files.find(isOverlay);

  return {
    readFileId: readFile?.id ?? null,
    readFileFormat: readFile?.format ?? null,
    readAlongFileId: readAlongFile?.id ?? null,
    hasAudio: files.some((file) => file.format != null && isAudioFormat(file.format)),
  };
}
