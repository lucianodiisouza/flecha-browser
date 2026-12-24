/**
 * What the Watch page remembers of what was watched: where each title was left, for "Continue
 * watching", and which stream it was, to take the same one again or for the next episode.
 * Kept in this profile only (chrome.storage.local), never sent to an add-on.
 */
import type { Details, Preview, Stream, Video } from './addonProtocol';

export interface Watching {
  type: string;
  id: string;
  name: string;
  poster?: string;
  background?: string;
  /** The video to go on with: the title's own id for a film. */
  videoId: string;
  episode?: { season?: number; episode?: number; title: string };
  /** Seconds. */
  time: number;
  duration: number;
  updated: number;
  stream?: StreamMark;
  /** Watched to its end, with nothing after it. */
  done?: boolean;
  /** How far each of its videos was watched, from 0 to 1. */
  seen: Record<string, number>;
}

/** Enough to know a stream again when its add-on is asked another time: addresses can change. */
export interface StreamMark {
  addon: string;
  name: string;
  group?: string;
  url?: string;
}

const MAX_TITLES = 200;
/** The rest is the end credits. */
const FINISHED = 0.95;
/** Less than this is opening a film by mistake. */
const STARTED_SECONDS = 5;

export const sameTitle = (a: { type: string; id: string }, b: { type: string; id: string }) => a.type === b.type && a.id === b.id;

// ---- episodes -----------------------------------------------------------------

/** A series' seasons in order, the specials (season 0) last; none for a title without seasons. */
export function seasonsOf(videos: Video[]): number[] {
  const seasons = new Set(videos.flatMap((v) => v.season ?? []));
  return [...seasons].sort((a, b) => (a || Infinity) - (b || Infinity));
}

/** The videos of one season in order; every video, as the add-on lists them, when there are no seasons. */
export function episodesOf(videos: Video[], season: number | undefined): Video[] {
  if (season === undefined) return videos;
  return videos.filter((v) => v.season === season).sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0));
}

/** The episode after this one, if it is out: the season's next, or the next season's first. Specials don't follow a season. */
export function nextVideo(videos: Video[], id: string, now: number): Video | undefined {
  const current = videos.find((v) => v.id === id);
  if (!current) return undefined;
  const seasons = current.season === 0 ? [0] : seasonsOf(videos).filter((s) => s !== 0);
  const all = current.season === undefined ? videos : seasons.flatMap((s) => episodesOf(videos, s));
  const next = all[all.indexOf(current) + 1];
  return next && (next.released ?? 0) <= now ? next : undefined;
}

/** "S2 E5"; nothing for a video outside a season. */
export const episodeCode = (video: { season?: number; episode?: number } | undefined) =>
  video?.season !== undefined && video.episode !== undefined ? `S${video.season} E${video.episode}` : '';

// ---- where it was left ------------------------------------------------------------

export interface Position {
  title: Preview | Details;
  /** The episode; unset for a film. */
  video?: Video;
  time: number;
  duration: number;
  stream?: StreamMark;
  now: number;
}

/** The list once a title has been watched up to `time`; the last one watched is first. */
export function recordPosition(watched: Watching[], at: Position): Watching[] {
  const { title, video, time, duration } = at;
  if (!(duration > 0) || !Number.isFinite(duration) || !(time >= STARTED_SECONDS)) return watched;
  const before = watched.find((w) => sameTitle(w, title));
  const videos = 'videos' in title ? title.videos : [];
  const videoId = video?.id ?? title.id;
  const entry: Watching = {
    type: title.type,
    id: title.id,
    name: title.name,
    ...(title.poster && { poster: title.poster }),
    ...('background' in title && title.background && { background: title.background }),
    videoId,
    ...(video && { episode: { season: video.season, episode: video.episode, title: video.title } }),
    time,
    duration,
    updated: at.now,
    ...(at.stream && { stream: at.stream }),
    seen: { ...before?.seen, [videoId]: Math.max(before?.seen[videoId] ?? 0, Math.min(1, time / duration)) },
  };
  if (time / duration >= FINISHED) {
    entry.seen[videoId] = 1;
    const next = video && nextVideo(videos, video.id, at.now);
    // Go on with the next episode, from its beginning.
    if (next) Object.assign(entry, { videoId: next.id, episode: { season: next.season, episode: next.episode, title: next.title }, time: 0, duration: 0 });
    else entry.done = true;
  }
  return [entry, ...watched.filter((w) => w !== before)].slice(0, MAX_TITLES);
}

/** The titles of "Continue watching". */
export const toContinue = (watched: Watching[]) => watched.filter((w) => !w.done).sort((a, b) => b.updated - a.updated);

/** Where to start a video: where it was left, or the beginning. */
export const resumeTime = (watched: Watching | undefined, videoId: string) => (watched && !watched.done && watched.videoId === videoId ? watched.time : 0);

/** What was saved, if it still reads as such. */
export const parseWatched = (value: unknown): Watching[] =>
  Array.isArray(value) ? value.filter((w): w is Watching => !!w && typeof w.id === 'string' && typeof w.type === 'string' && typeof w.videoId === 'string' && typeof w.time === 'number' && !!w.seen) : [];

// ---- the same stream again ---------------------------------------------------------

export const markOf = (addon: string, stream: Stream): StreamMark => ({
  addon,
  name: stream.name,
  ...(stream.group && { group: stream.group }),
  ...(stream.kind === 'url' && { url: stream.url }),
});

/** Among an add-on's streams, the one that plays here and is of the same kind as the one before: same file, same group, else same name. */
export function matchStream(streams: Stream[], mark: StreamMark): Extract<Stream, { kind: 'url' }> | undefined {
  const playable = streams.filter((s) => s.kind === 'url');
  return playable.find((s) => s.url === mark.url) ?? (mark.group ? playable.find((s) => s.group === mark.group) : undefined) ?? playable.find((s) => s.name === mark.name);
}
