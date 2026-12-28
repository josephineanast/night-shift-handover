import type { HandoverRequest } from './schema.js';
import { addDays, DAY_MS, isValidDate, shiftEnd, shiftMorning } from './time.js';

export interface Segment {
  id: string;
  kind: 'event' | 'log';
  text: string;
  at: number;
  timestamp: string | null;
  /** Morning date closing the shift this entry belongs to; null if unknown. */
  shift: string | null;
  type?: string;
  status?: string;
  room: string | null;
  guest: string | null;
  preamble?: boolean;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

interface Found { index: number; date: string }

function inferYear(month: number, day: number, ref: string): string | null {
  const y = Number(ref.slice(0, 4));
  const refMs = Date.parse(`${ref}T00:00:00Z`);
  let best: string | null = null;
  let bestDist = Infinity;
  for (const year of [y - 1, y, y + 1]) {
    const d = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (!isValidDate(d)) continue;
    const dist = Math.abs(Date.parse(`${d}T00:00:00Z`) - refMs);
    if (dist < bestDist) { best = d; bestDist = dist; }
  }
  return best;
}

function findDates(line: string, ref: string): Found[] {
  const out: Found[] = [];
  const push = (index: number, y: string | undefined, m: number, d: number) => {
    const date = y ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : inferYear(m, d, ref);
    if (date && isValidDate(date)) out.push({ index, date });
  };
  const month = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
  for (const m of line.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) push(m.index, m[1], Number(m[2]), Number(m[3]));
  for (const m of line.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MON}\\b\\.?(?:,?\\s+(\\d{4}))?`, 'gi'))) {
    push(m.index, m[3], month(m[2]!), Number(m[1]));
  }
  for (const m of line.matchAll(new RegExp(`\\b${MON}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, 'gi'))) {
    push(m.index, m[3], month(m[1]!), Number(m[2]));
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Morning date described by a log heading, or null. */
export function headingMorning(line: string, ref: string): string | null {
  const dates = findDates(line, ref);
  if (dates.length === 0) return null;
  const first = dates[0]!;
  const second = dates[1];
  if (second && second.date === addDays(first.date, 1)) return second.date;
  const before = line.slice(0, first.index).toLowerCase();
  if (/(morning|handover|shift ending|ending)\W*(of|for|on)?\W*(\w+day|mon|tue|wed|thu|fri|sat|sun)?\W*$/.test(before)) return first.date;
  return addDays(first.date, 1);
}

const HEADING = /^\s{0,3}#{1,6}\s+/;
const BULLET = /^\s*(?:[-*•+]|\d{1,3}[.)])\s+/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

function isPlainHeader(line: string, ref: string): boolean {
  const t = line.trim();
  if (t.length > 100 || BULLET.test(t)) return false;
  return /^(night|shift|log|handover|date|morning)\b/i.test(t) && findDates(t, ref).length > 0;
}

export function splitProse(prose: string, ref: string): { text: string; shift: string | null; preamble: boolean }[] {
  const out: { text: string; shift: string | null; preamble: boolean }[] = [];
  let shift: string | null = null;
  let seenDated = false;
  let start = -1;
  let end = -1;
  const flush = () => {
    if (start >= 0) {
      const text = prose.slice(start, end).trim();
      if (text) out.push({ text, shift, preamble: !seenDated });
    }
    start = -1;
  };
  let offset = 0;
  for (const raw of prose.split('\n')) {
    const lineStart = offset;
    offset += raw.length + 1;
    const line = raw.replace(/\r$/, '');
    if (!line.trim() || RULE.test(line)) { flush(); continue; }
    if (HEADING.test(line) || isPlainHeader(line, ref)) {
      flush();
      const d = headingMorning(line, ref);
      if (d) { shift = d; seenDated = true; }
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      flush();
      start = lineStart + bullet[0].length;
      end = lineStart + line.length;
      continue;
    }
    if (start < 0) start = lineStart;
    end = lineStart + line.length;
  }
  flush();
  if (!seenDated) for (const s of out) s.preamble = false;
  return out;
}

export function buildSegments(req: HandoverRequest): { segments: Segment[]; excluded: number } {
  const tz = req.hotel.timezone;
  const cutoff = shiftEnd(req.morningDate, tz);
  const segments: Segment[] = [];
  let excluded = 0;

  for (const e of req.events) {
    const at = Date.parse(e.timestamp);
    if (at > cutoff) { excluded++; continue; }
    segments.push({
      id: e.id, kind: 'event', text: e.description, at, timestamp: e.timestamp,
      shift: shiftMorning(at, tz), type: e.type, status: e.status,
      room: e.room ?? null, guest: e.guest ?? null,
    });
  }

  const taken = new Set(req.events.map((e) => e.id));
  const latestEvent = req.events.reduce((m, e) => Math.max(m, Date.parse(e.timestamp)), -Infinity);
  const ref = Number.isFinite(latestEvent) ? shiftMorning(latestEvent, tz) : req.morningDate;
  let n = 0;
  const prose = splitProse(req.proseText, ref);
  const firstDated = prose.find((p) => p.shift)?.shift ?? null;
  prose.forEach((p, i) => {
    const shift = p.shift ?? (p.preamble ? firstDated : null);
    if (shift && shift > req.morningDate) { excluded++; return; }
    let id: string;
    do id = `log_${String(++n).padStart(3, '0')}`; while (taken.has(id));
    const base = shift ? shiftEnd(shift, tz) - DAY_MS / 6 : cutoff - DAY_MS / 6;
    segments.push({
      id, kind: 'log', text: p.text, at: base + i, timestamp: null, shift,
      room: null, guest: null, preamble: p.preamble || undefined,
    });
  });

  segments.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  return { segments, excluded };
}
