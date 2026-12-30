/** How fast each download goes: Chromium only tells how much of it is there. */

/** Over the last few seconds, so that the number can be read; a moment without anything lowers it. */
const WINDOW_MS = 4_000;
/** Before that, whatever it says is chance. */
const FIRST_MS = 1_000;

export class DownloadSpeeds {
  private marks = new Map<string, Array<{ at: number; bytes: number }>>();

  /** Bytes per second, once there is something to tell it by. */
  of(id: string, bytes: number, now: number): number | undefined {
    let marks = this.marks.get(id);
    // Begun again from the start.
    if (!marks || marks.at(-1)!.bytes > bytes) this.marks.set(id, (marks = []));
    marks.push({ at: now, bytes });
    while (marks.length > 2 && now - marks[1].at >= WINDOW_MS) marks.shift();
    const span = now - marks[0].at;
    return span < FIRST_MS ? undefined : ((bytes - marks[0].bytes) * 1000) / span;
  }

  /** Forgets the others: done, stopped or paused, they begin anew. */
  keep(ids: ReadonlySet<string>) {
    for (const id of this.marks.keys()) if (!ids.has(id)) this.marks.delete(id);
  }
}
