export const ENVE_DISCOVERY_MODES = ["all", "read", "listen", "paired", "read-along"] as const;
export type EnveDiscoveryMode = (typeof ENVE_DISCOVERY_MODES)[number];

export const ENVE_DISCOVERY_TAG_LIMIT = 10;

export interface EnveDiscoveryTag {
  id: number;
  name: string;
}

export interface EnveDiscoveryTags {
  tags: (EnveDiscoveryTag & { bookCount: number })[];
  hasMore: boolean;
}

export interface EnveDiscoveryBook {
  tags: EnveDiscoveryTag[];
  id: number;
  title: string;
  authors: string[];
  narrators: string[];
  hasCover: boolean;
  seriesName: string | null;
  seriesIndex: string | null;
  readFileId: number | null;
  readFileFormat: string | null;
  readAlongFileId: number | null;
  audioFile: { id: number; format: string } | null;
  durationSeconds: number | null;
  readPercentage: number | null;
  audioPercentage: number | null;
  narrationPercentage: number | null;
}

export interface EnveDiscovery {
  books: EnveDiscoveryBook[];
  selectedTags?: EnveDiscoveryTag[];
  hasMore: boolean;
}
