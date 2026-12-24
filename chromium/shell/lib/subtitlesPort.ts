/** What the background says to the page that shows subtitles, and to the offscreen page, and back. */
import type { SubtitleSize, Word } from '../../shared/subtitles';

export const PAGE_PORT = 'subtitles';
export const OFFSCREEN_PORT = 'subtitles-offscreen';
export const OFFSCREEN_PAGE = 'subtitlesOffscreen.html';

/** What a frame has to play, as its content script answers. */
export interface MediaLook {
  /** Higher is likelier to be what the person is watching. */
  score: number;
  kind: 'video' | 'audio';
  url: string;
  /** In seconds; nothing for a live stream. */
  duration?: number;
  /** Encrypted (DRM): the browser hands its sound to nobody. */
  protected: boolean;
  /** The names of subtitles it has already, or an empty one when the player has a button for them. */
  captions: string[];
}

/** Why a page's sound can't be had from its player. */
export type Unheard = 'blocked' | 'protected' | 'none';
export type UnreadWhy = 'blocked' | 'streamed' | 'too-big' | 'no-sound';

export type ToPage =
  /** `capture`: take the player's sound here; else it comes from the tab as a whole. */
  | { op: 'live'; size: SubtitleSize; capture: boolean }
  | { op: 'ready' }
  | { op: 'heard'; epoch: number; piece: number; final: boolean; at: number; length: number; words: Word[] }
  /** Read what the player plays and send it; without `as`, only get ready to show it. */
  | { op: 'file'; size: SubtitleSize; as?: 'bytes' | 'pcm' }
  | { op: 'next' }
  | { op: 'read'; words: Word[]; language?: string }
  | { op: 'size'; size: SubtitleSize }
  | { op: 'export'; format: 'srt' | 'vtt' }
  /** Live ones are over; the words so far stay, to be saved. */
  | { op: 'end' }
  /** Nothing of them stays. */
  | { op: 'close' };

export type FromPage =
  | { op: 'audio'; epoch: number; at: number; pcm: string; peak: number }
  | { op: 'pause' }
  | { op: 'jump'; epoch: number }
  | { op: 'unheard'; why: Unheard }
  | { op: 'part'; data: string; last: boolean }
  | { op: 'unread'; why: UnreadWhy }
  /** How many words there are to save. */
  | { op: 'kept'; words: number }
  | { op: 'size'; size: SubtitleSize }
  | { op: 'export'; format: 'srt' | 'vtt'; text: string }
  /** Stopped from the subtitles themselves. */
  | { op: 'stop' };

export type ToOffscreen =
  /** Listen to a tab (chrome.tabCapture), and play it on, since capturing it takes it from the speakers. */
  | { op: 'listen'; stream: string; audible: boolean }
  | { op: 'audible'; audible: boolean }
  | { op: 'read'; url: string; as: 'bytes' | 'pcm' }
  | { op: 'next' };

export type FromOffscreen =
  | { op: 'audio'; at: number; pcm: string; peak: number }
  | { op: 'unheard'; detail: string }
  | { op: 'part'; data: string; last: boolean }
  | { op: 'unread'; why: UnreadWhy };
