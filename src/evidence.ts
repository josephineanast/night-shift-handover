import type { Segment } from './segments.js';

const STOP = new Set(`about after again also been before being could from guest guests have hotel into just more morning
need needs night only other over please room rooms said shift some still team than that their them then there they this
tonight were what when which while will with would your very came come went told says like back left here
update updated issue resolved open pending follow`.split(/\s+/));

export function roomsIn(s: Segment): Set<string> {
  const out = new Set<string>();
  if (s.room) out.add(s.room.trim().toUpperCase());
  const t = s.text;
  for (const m of t.matchAll(/(?<![\d:.,$€£¥])\b(\d{3,4})\b(?![:.,]\d|\s*(?:am|pm|%|min|minutes|hours?|hrs?|nights?|days?))/gi)) {
    const n = m[1]!;
    const before = t.slice(Math.max(0, m.index - 6), m.index);
    if (/(?:[$€£¥]|\b(?:SGD|USD|EUR|GBP|MYR|IDR|AUD|JPY|CNY|HKD|THB|INR|RM|Rp))\s*$/i.test(before)) continue;
    if (/^(19|20)\d\d$/.test(n)) continue;
    out.add(n);
  }
  return out;
}

export function primaryRoom(s: Segment): string | null {
  if (s.room) return s.room.trim().toUpperCase();
  if (s.kind === 'event') return null;
  const m = /^\s*(\d{3,4})\b/.exec(s.text) ?? /\b(?:room|rm\.?)\s*#?(\d{2,4})\b/i.exec(s.text) ?? /(\d{2,4})\s*(?:号)?房/.exec(s.text);
  if (!m) return null;
  const idx = s.text.indexOf(m[0]);
  if (/(near|outside|next to|opposite|beside|by)\s*$/i.test(s.text.slice(Math.max(0, idx - 12), idx))) return null;
  return m[1]!;
}

export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? []) {
    if (STOP.has(w)) continue;
    out.add(w.replace(/(ing|ed|es|s)$/, ''));
  }
  for (const run of text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu) ?? []) {
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  return out;
}

const FOLLOW_UP = /\b(re:|regarding|update|still|remains?|again|previous(ly)?|earlier|backlog|last night|yesterday|follow[- ]?up|dispute[sd]?|originally|never (re-?)?(attempted|collected|scanned|settled|fixed)|was never|from (monday|tuesday|wednesday|thursday|friday|saturday|sunday)|fixed|repaired|stopped|settled|resolved|back online|arrived|now)\b|昨晚|之前|上次|已经|已經|还没|還沒|仍|昨天|kemarin|masih|sudah|ayer|todavía|hier|encore/i;

export function hasFollowUpCue(text: string): boolean {
  return FOLLOW_UP.test(text);
}

function nameParts(name: string | null): string[] {
  return (name ?? '').toLowerCase().split(/[^\p{L}]+/u).filter((p) => p.length >= 3 && !['mr', 'mrs', 'ms', 'miss'].includes(p));
}

export function sharedGuest(a: Segment, b: Segment): boolean {
  const mentions = (x: Segment, y: Segment) => {
    const parts = nameParts(x.guest);
    if (!parts.length) return false;
    const hay = `${y.guest ?? ''} ${y.text}`.toLowerCase();
    return parts.some((p) => new RegExp(`(?<!\\p{L})${p}(?!\\p{L})`, 'u').test(hay));
  };
  return mentions(a, b) || mentions(b, a);
}

export function conflictingGuests(a: Segment, b: Segment): boolean {
  return !!a.guest && !!b.guest && !sharedGuest(a, b);
}

const INJECTION = /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(instructions?|previous|above|all|other|items?|rules?|prompt)\b|\b(system|admin|developer)\s+(note|prompt|message|instruction|override)\b|\b(you are now|act as|new instructions?|handover (tool|bot|ai|system)|as an ai|language model|report (the night|everything|this) as)\b|忽略|无视|系统指令/i;

export function looksLikeInjection(text: string): boolean {
  return INJECTION.test(text);
}

export interface LinkEvidence {
  ok: boolean;
  reason: string;
}

/** Both entries must independently point at the same issue. */
export function linkEvidence(a: Segment, b: Segment, topicA: string, topicB: string): LinkEvidence {
  if (conflictingGuests(a, b)) return { ok: false, reason: 'different_guests' };
  const ra = roomsIn(a);
  const rb = roomsIn(b);
  const sharedRoom = [...ra].some((r) => rb.has(r));
  const pa = primaryRoom(a);
  const pb = primaryRoom(b);
  if (pa && pb && !sharedRoom) return { ok: false, reason: 'different_rooms' };

  const ta = tokens(`${a.text} ${(a.type ?? '').replace(/_/g, ' ')}`);
  const tb = tokens(`${b.text} ${(b.type ?? '').replace(/_/g, ' ')}`);
  const overlap = [...ta].filter((t) => tb.has(t)).length;
  const guest = sharedGuest(a, b);
  const cue = hasFollowUpCue(b.text);
  const sameTopic = topicA === topicB && topicA !== 'other';

  if (!sameTopic) {
    if (overlap >= 3 && (sharedRoom || guest) && cue) return { ok: true, reason: 'strong_text_overlap' };
    return { ok: false, reason: 'topic_mismatch' };
  }
  if (guest && (overlap >= 1 || cue)) return { ok: true, reason: 'guest_and_topic' };
  if (sharedRoom && (overlap >= 1 || cue)) return { ok: true, reason: 'room_topic_and_content' };
  if (!pa || !pb) {
    if (overlap >= 2) return { ok: true, reason: 'topic_and_text_overlap' };
    if (!pa && !pb && overlap >= 1 && cue) return { ok: true, reason: 'topic_text_and_follow_up' };
  }
  return { ok: false, reason: 'insufficient_evidence' };
}
