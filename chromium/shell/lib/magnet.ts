/** Whether something typed, pasted or clicked is a magnet link; torrents.ts (beside this) reads what is in it. */
export const isMagnet = (link: unknown): link is string => typeof link === 'string' && /^\s*magnet:\?/i.test(link);
