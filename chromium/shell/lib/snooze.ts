/**
 * Snooze: when a tab put away for later comes back. The choices are in the computer's own
 * time, and built from the calendar rather than by adding hours: the day summer time begins
 * has 23 of them, and "tomorrow morning" is 9:00 all the same.
 */
import type { SnoozedTab } from '../../shared/types';

export interface SnoozeChoice {
  label: string;
  at: number;
}

const MORNING = 9;
const EVENING = 18;
/** Until this hour it's still the night before: at 1 am, "tomorrow morning" is the one you wake up to. */
const DAY_BEGINS = 5;

/** `hour` o'clock, `days` after the day `now` is in. */
function dayAt(now: Date, days: number, hour: number): number {
  const today = now.getDate() - (now.getHours() < DAY_BEGINS ? 1 : 0);
  return new Date(now.getFullYear(), now.getMonth(), today + days, hour).getTime();
}

export const tomorrowMorning = (now = new Date()) => dayAt(now, 1, MORNING);

/** What the tab menu and the command bar offer, soonest first, without what has passed. */
export function snoozeChoices(now = new Date()): SnoozeChoice[] {
  const weekday = new Date(dayAt(now, 0, 12)).getDay();
  /** Days until the next `day` (0 is Sunday), never today. */
  const until = (day: number) => (day - weekday + 7) % 7 || 7;
  const weekend = weekday === 0 || weekday === 6;
  return [
    { label: 'This Evening', at: dayAt(now, 0, EVENING) },
    { label: 'Tomorrow Morning', at: tomorrowMorning(now) },
    { label: weekend ? 'Next Weekend' : 'This Weekend', at: dayAt(now, until(6), MORNING) },
    { label: 'Next Week', at: dayAt(now, until(1), MORNING) },
  ]
    .filter((choice) => choice.at > now.getTime())
    .sort((a, b) => a.at - b.at);
}

/** A moment to come, as short as it can be: "18:00" today, "Thu 9:00" this week, else with its date. */
export function momentLabel(at: number, now = new Date(), locale?: string): string {
  const moment = new Date(at);
  const time = moment.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  if (moment.toDateString() === now.toDateString()) return time;
  // Up to six days ahead a weekday says which day it is.
  const inAWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7).getTime();
  const near = at > now.getTime() && at < inAWeek;
  const day = moment.toLocaleDateString(locale, near ? { weekday: 'short' } : { weekday: 'short', month: 'short', day: 'numeric', ...(moment.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  return `${day} ${time}`;
}

/** A moment as a datetime-local field writes it, in local time. */
export function fieldValue(at: number): string {
  const d = new Date(at);
  const pad = (n: number, length = 2) => String(n).padStart(length, '0');
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The moment typed in a datetime-local field, if it is one still to come. */
export function fieldMoment(value: string, now = Date.now()): number | undefined {
  if (!/^\d{4,}-\d\d-\d\dT\d\d:\d\d/.test(value)) return undefined;
  const at = new Date(value).getTime();
  return at > now ? at : undefined;
}

/** When the next snoozed tab is due; undefined with none. */
export function nextWake(snoozed: SnoozedTab[] = []): number | undefined {
  return snoozed.length ? Math.min(...snoozed.map((s) => s.wakeAt)) : undefined;
}
