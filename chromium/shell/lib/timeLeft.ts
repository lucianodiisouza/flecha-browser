/** How long a download still takes, as a sentence with its number: "3 min left". Nothing when it can't be told, or is too far off to mean anything. */
export function timeLeft(seconds: number | undefined): { text: string; n: number } | undefined {
  if (seconds === undefined || !(seconds > 0) || seconds > 7 * 86_400) return undefined;
  if (seconds < 60) return { text: '{n} s left', n: Math.ceil(seconds) };
  if (seconds < 90 * 60) return { text: '{n} min left', n: Math.round(seconds / 60) };
  if (seconds < 48 * 3600) return { text: '{n} h left', n: Math.round(seconds / 3600) };
  return { text: '{n} days left', n: Math.round(seconds / 86_400) };
}
