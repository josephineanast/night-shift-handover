export const DAY_MS = 24 * 60 * 60 * 1000;

export function isValidDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

const TS = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

export function isValidTimestamp(s: string): boolean {
  const m = TS.exec(s);
  if (!m) return false;
  if (!isValidDate(m[1]!)) return false;
  if (Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4] ?? 0) > 59) return false;
  if (m[5] !== 'Z' && parseOffset(m[5]!) === null) return false;
  return !Number.isNaN(Date.parse(s));
}

/** Offset in minutes east of UTC, or null if not an offset string. */
export function parseOffset(tz: string): number | null {
  if (tz === 'Z' || tz === 'UTC') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(tz);
  if (!m) return null;
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (h > 14 || min > 59) return null;
  return (m[1] === '-' ? -1 : 1) * (h * 60 + min);
}

export function isValidTimezone(tz: string): boolean {
  if (parseOffset(tz) !== null) return true;
  if (!tz.includes('/')) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function offsetAt(tz: string, instant: number): number {
  const fixed = parseOffset(tz);
  if (fixed !== null) return fixed;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - instant) / 60000);
}

/** Instant of 07:00 on `date` in the hotel timezone. */
export function shiftEnd(date: string, tz: string): number {
  const local = Date.parse(`${date}T07:00:00Z`);
  let guess = local - offsetAt(tz, local) * 60000;
  guess = local - offsetAt(tz, guess) * 60000;
  return guess;
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

export function localDate(instant: number, tz: string): string {
  return new Date(instant + offsetAt(tz, instant) * 60000).toISOString().slice(0, 10);
}

export function localHour(instant: number, tz: string): number {
  return new Date(instant + offsetAt(tz, instant) * 60000).getUTCHours();
}

/** The morning date that closes the shift containing `instant`. */
export function shiftMorning(instant: number, tz: string): string {
  const d = localDate(instant, tz);
  return instant <= shiftEnd(d, tz) ? d : addDays(d, 1);
}
