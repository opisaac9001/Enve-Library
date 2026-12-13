export const CLUB_CHECKPOINTS = [0, 25, 50, 75, 100] as const;
export interface ClubSummary {
  id: number;
  name: string;
  host: boolean;
}
export interface ClubHostCandidates {
  members: { id: number; name: string }[];
  next: number | null;
}
export interface ClubSelection {
  id: number;
  bookId: number;
  title: string;
}
export interface ClubMeeting {
  id: number;
  startsAt: string;
  checkpoint: number;
  going: number;
  attending: boolean;
}
export interface ClubAgenda extends ClubSelection {
  clubId: number;
  name: string;
  finishBy: string | null;
  startsAt: string | null;
  checkpoint: number | null;
}
export interface ClubArchive {
  picks: (ClubSelection & { closedAt: string | null })[];
  next: number | null;
}
export interface ClubPost {
  id: number;
  author: string;
  body: string;
  checkpoint: number;
  postedAt: string;
  mine: boolean;
}
export interface ClubThreadPage {
  posts: ClubPost[];
  next: number | null;
}
export interface ClubRead extends ClubSelection {
  finishBy: string | null;
  progress: number;
  offline: number;
  posts: ClubPost[];
  olderCheckpoints: number[];
}
export interface ClubRoom extends ClubSummary {
  readers: number;
  ballot: (ClubSelection & { votes: number; mine: boolean })[];
  current: (ClubRead & { meeting: ClubMeeting | null }) | null;
  restricted: boolean;
}
