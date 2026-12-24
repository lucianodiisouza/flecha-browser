/**
 * Who fetches which part of a file. Pieces wait in a queue, so a slow connection takes fewer of
 * them. When none is left, a connection with nothing to do takes over part of what the one
 * that will be last still has to do, so the end doesn't wait for the slowest.
 */

const MB = 1024 * 1024;
/** Less isn't worth a new request. */
const MIN_SHARE = MB / 2;
/** Seconds a small rest may take before a faster connection fetches it instead. */
const SLOW = 5;

/** From `at` up to, not including, `end`. `at` moves on as bytes come in; `end` may come closer. */
export interface Piece {
  at: number;
  end: number;
}

/** Big enough that asking for the next one costs little, small enough to share out. */
export const pieceSize = (total: number) => Math.min(Math.max(Math.ceil(total / 16), 4 * MB), 64 * MB);

export class Pieces {
  private waiting: Piece[] = [];
  private taken = new Set<Piece>();

  constructor(total: number, size = pieceSize(total)) {
    for (let at = 0; at < total; at += size) this.waiting.push({ at, end: Math.min(at + size, total) });
  }

  /** The next piece for a connection of this speed, or none if the others are better left to finish. */
  take(speed: number, speedOf: (piece: Piece) => number): Piece | undefined {
    const piece = this.waiting.shift() ?? this.share(speed, speedOf);
    if (piece) this.taken.add(piece);
    return piece;
  }

  private share(speed: number, speedOf: (piece: Piece) => number): Piece | undefined {
    const timeLeft = (piece: Piece) => (piece.end - piece.at) / Math.max(speedOf(piece), 1);
    const last = [...this.taken].sort((a, b) => timeLeft(b) - timeLeft(a))[0];
    if (!last) return undefined;
    // Both would end at the same time. One that hasn't been timed yet counts as just as fast.
    const theirs = speedOf(last);
    const left = last.end - last.at;
    let size = Math.floor(left * (speed ? speed / (speed + theirs) : 0.5));
    if (size < MIN_SHARE) {
      // Unless it has all but stopped: then all of what it still had.
      if (speed <= theirs || timeLeft(last) < SLOW) return undefined;
      size = left;
    }
    const piece = { at: last.end - size, end: last.end };
    last.end = piece.at;
    return piece;
  }

  /** Done with a piece: what is missing of it goes to whoever asks next. */
  giveBack(piece: Piece) {
    this.taken.delete(piece);
    if (piece.at < piece.end) this.waiting.unshift({ at: piece.at, end: piece.end });
  }
}
