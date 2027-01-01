import { createHash } from 'node:crypto';
import { GenerationError, type Generator } from './app.js';
import { hasFollowUpCue, linkEvidence, looksLikeInjection, primaryRoom, roomsIn } from './evidence.js';
import { log, type LogContext } from './log.js';
import { validateAnalysis, type Analyzer, type EntryAnalysis, type Link, type Signal } from './model.js';
import type { Handover, HandoverItem, HandoverRequest, Priority, Source, State } from './schema.js';
import { buildSegments, type Segment } from './segments.js';
import { addDays, localDate, localHour } from './time.js';

interface Entry {
  seg: Segment;
  a: EntryAnalysis | undefined;
  status: 'open' | 'resolved';
  signals: Set<Signal>;
  flags: Set<string>;
  related: Set<string>;
  injection: boolean;
}

const RESOLVED = new Set(['resolved', 'closed', 'done', 'completed', 'complete', 'fixed']);
const OPEN = new Set(['unresolved', 'pending', 'open', 'in_progress', 'in-progress', 'outstanding', 'todo']);

const CODE_SIGNALS: [Signal, RegExp][] = [
  ['safety', /\b(fire|smoke|injur\w*|unwell|ambulance|medical|leak\w*|flood\w*|gas|hazard|emergenc\w*|bleed\w*)\b|受伤|着火|漏水|不舒服/i],
  ['compliance', /\b(compliance|immigration|regulat\w*|visa|police|legal)\b|\bpassports?\b.{0,40}\b(scan\w*|submit\w*|backlog|immigration|reporting)\b|\b(scan\w*|submit\w*|backlog).{0,40}\bpassports?\b|移民|扫描.{0,12}护照|护照.{0,12}(扫描|提交)/i],
  ['money', /\b(deposit|charg\w*|refund\w*|payment|paid|unpaid|invoice|billing|fee|finance|card declined|disput\w*)\b|费用|押金|收费|退款/i],
  ['approval_needed', /\b(approv\w*|manager to|to decide|for (the )?morning team to decide|proposes?)\b/i],
  ['deadline', /\b(deadline|overdue|within \d+ hours?|\d+ hours? from|before check-?out|checks? out|checking out|leaving at|catch (a|the|his|her|their) flight|scheduled .{0,20}morning)\b|退房|赶飞机|截止/i],
  ['follow_up', /\b(follow[- ]?up|needs?|chase|to confirm|investigat\w*|holding|waiting|disput\w*)\b|尽快|需要/i],
  ['guest_blocked', /\b(out of order|locked out|cannot (leave|check[- ]?in|use the room)|can'?t (leave|check[- ]?in)|safe (is |was )?(broken|stuck|locked)|won'?t open)\b|保险箱|打不开|走不了|不能走/i],
  ['awareness_only', /\b(logged for awareness|for awareness only|fyi only)\b/i],
];

const STILL_OPEN = /\b(still|not yet|never|unresolved|out of order|needs?|waiting|disput\w*)\b|还没|仍|打不开|走不了/i;
const NON_ENGLISH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Thai}]/u;
const SETTLED = /\b(settled|charged|resolved|fixed|repaired)\b|已经|收了|settle/i;
const DISPUTED = /\b(disput\w*|contest\w*|could not verify|investigat\w*|says? (he|she|they))\b|争议|不承认/i;

const OPERATIONAL = /\b(room|guest|broken|issue|problem|leak|acting up|not working|complain\w*|deposit|check-?in|check-?out|noise|key|safe)\b|房|客人/i;

function analyzeEntry(seg: Segment, a: EntryAnalysis | undefined): Entry {
  const flags = new Set<string>();
  // Priority uses only signals read from the source text, so a repeated request cannot change rank.
  const signals = new Set<Signal>();
  const injection = looksLikeInjection(seg.text) || !!a?.flags.includes('suspicious_instruction');

  if (!a) flags.add('Not classified automatically; review the source.');
  for (const f of a?.flags ?? []) {
    if (f === 'incomplete') flags.add('Incomplete entry; details needed to act are missing.');
    if (f === 'contradictory') flags.add('Entry appears contradictory.');
    if (f === 'ambiguous_date') flags.add('Ambiguous date in this entry.');
  }

  if (injection) {
    flags.add('Contains instructions aimed at the handover tool; treated as data only.');
    return { seg, a, status: 'open', signals: new Set<Signal>(['security_concern']), flags, related: new Set(), injection };
  }

  const hay = `${(seg.type ?? '').replace(/_/g, ' ')} ${seg.text}`;
  for (const [sig, re] of CODE_SIGNALS) if (re.test(hay)) signals.add(sig);

  let status: 'open' | 'resolved';
  if (seg.kind === 'event') {
    const rec = seg.status!.toLowerCase().trim();
    const recorded = RESOLVED.has(rec) ? 'resolved' : OPEN.has(rec) ? 'open' : null;
    if (!recorded) {
      flags.add(`Unrecognised status "${seg.status}"; treated as open.`);
      status = 'open';
    } else if (recorded === 'resolved' && a && a.status !== 'resolved') {
      flags.add('Recorded as resolved, but the description suggests it is still outstanding.');
      status = 'open';
    } else if (recorded === 'open' && a?.status === 'resolved') {
      flags.add(`Recorded as ${seg.status}, but the description reads as resolved.`);
      status = 'open';
    } else {
      status = recorded;
    }
    if (!seg.text.trim()) flags.add('Empty description.');
  } else {
    status = a?.status === 'resolved' && !STILL_OPEN.test(seg.text) ? 'resolved' : 'open';
    if (a?.status === 'unclear') flags.add('Unclear whether this was resolved.');
    if (status === 'open' && a?.status === 'resolved') flags.add('Description still reads as outstanding.');
  }
  if (a?.flags.includes('contradictory')) status = 'open';
  if (seg.kind === 'log' && !seg.shift) flags.add('Log entry has no identifiable date.');
  if (seg.preamble) flags.add('Log text appears before any dated section; date is assumed.');
  return { seg, a, status, signals, flags, related: new Set(), injection };
}

function isDroppableContext(e: Entry): boolean {
  const { seg, a } = e;
  if (seg.kind !== 'log' || a?.kind !== 'context' || e.injection) return false;
  if (seg.preamble && seg.text.trimStart().startsWith('>')) return true;
  if (roomsIn(seg).size > 0) return false;
  if (a.signals.length > 0 || a.flags.length > 0) return false;
  return !OPERATIONAL.test(seg.text);
}

const RELATIVE_TOMORROW = /\b(tomorrow|tmrw|tmr)\b|明天|明日|明早|besok|mañana|demain|esok/i;
const RELATIVE_OTHER = /\b(yesterday|last night|next week|in \d+ days?)\b|昨天|昨晚|下周/i;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Anchor relative dates to the entry they were written in. */
export function dateNotes(seg: Segment, tz: string): { notes: string[]; ambiguous: boolean } {
  const notes: string[] = [];
  let ambiguous = false;
  if (!seg.shift) return { notes, ambiguous };
  const written = seg.kind === 'event' ? localDate(seg.at, tz) : addDays(seg.shift, -1);
  const afterMidnight = seg.kind === 'event' ? localHour(seg.at, tz) < 7 : true;

  if (RELATIVE_TOMORROW.test(seg.text)) {
    if (afterMidnight) {
      ambiguous = true;
      notes.push(`"tomorrow" was written during the shift ending ${seg.shift}; it may mean ${seg.shift} or ${addDays(seg.shift, 1)}.`);
    } else {
      notes.push(`"tomorrow" was written on ${written}, so it refers to ${addDays(written, 1)}.`);
    }
  }
  if (RELATIVE_OTHER.test(seg.text)) notes.push(`Relative dates are anchored to the shift ending ${seg.shift}.`);

  const wd = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i.exec(seg.text);
  if (wd && !/\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(seg.text)) {
    const target = WEEKDAYS.indexOf(wd[1]!.toLowerCase());
    const base = new Date(`${written}T00:00:00Z`).getUTCDay();
    const ahead = (target - base + 7) % 7;
    const back = (base - target + 7) % 7;
    const before = seg.text.slice(Math.max(0, wd.index - 20), wd.index).toLowerCase();
    const after = seg.text.slice(wd.index + wd[0].length, wd.index + wd[0].length + 12).toLowerCase();
    const past = /\b(from|since|during|last|previous)\s*$/.test(before) || /^['’]s\s+(shift|night)/.test(after);
    const future = /\b(next|until|till|scheduled( for)?|booked( for)?|due|coming)\s*$/.test(before);
    const anchor = `"${wd[0]}" was written during the shift ending ${seg.shift}`;
    if (ahead === 0) {
      ambiguous = true;
      notes.push(`${anchor}; it may mean ${written} or another week.`);
    } else if (past && !future) notes.push(`${anchor}; likely refers to ${addDays(written, -back)}.`);
    else if (future && !past) notes.push(`${anchor}; likely refers to ${addDays(written, ahead)}.`);
    else {
      ambiguous = true;
      notes.push(`${anchor}; it may mean ${addDays(written, -back)} or ${addDays(written, ahead)}.`);
    }
  }
  return { notes, ambiguous };
}

class Threads {
  parent = new Map<string, string>();
  find(x: string): string {
    const p = this.parent.get(x) ?? x;
    if (p === x) return x;
    const r = this.find(p);
    this.parent.set(x, r);
    return r;
  }
  union(a: string, b: string) { this.parent.set(this.find(b), this.find(a)); }
}

function linkEntries(entries: Map<string, Entry>, links: Link[], ctx: LogContext) {
  const threads = new Threads();
  const contradictions: [string, string][] = [];
  const ordered = [...links].sort((x, y) => (entries.get(x.later)?.seg.at ?? 0) - (entries.get(y.later)?.seg.at ?? 0));
  for (const l of ordered) {
    let a = entries.get(l.earlier);
    let b = entries.get(l.later);
    if (!a || !b || a === b) continue;
    if (a.seg.at > b.seg.at) [a, b] = [b, a];

    const ev = linkEvidence(a.seg, b.seg, a.a?.topic ?? 'other', b.a?.topic ?? 'other');
    let reason = ev.reason;
    let ok = ev.ok;
    if (ok && l.confidence !== 'high') { ok = false; reason = 'low_confidence'; }
    if (ok && (a.injection || b.injection)) { ok = false; reason = 'suspicious_entry'; }
    if (ok && (!a.seg.shift || !b.seg.shift)) { ok = false; reason = 'undated_entry'; }
    if (ok && l.relation !== 'contradiction' && a.status === 'resolved' && b.status === 'resolved') {
      ok = false; reason = 'both_already_resolved';
    }
    if (ok && l.relation === 'resolution' && b.status !== 'resolved') { ok = false; reason = 'resolution_not_supported'; }
    if (ok && l.relation === 'update' && a.status === 'resolved' && !hasFollowUpCue(b.seg.text)) {
      ok = false; reason = 'earlier_already_resolved';
    }

    log(ok ? 'info' : 'warn', ok ? 'link_accepted' : 'link_rejected', { ...ctx, earlier: a.seg.id, later: b.seg.id, relation: l.relation, reason });
    if (!ok) {
      if (reason === 'both_already_resolved') continue;
      a.related.add(b.seg.id);
      b.related.add(a.seg.id);
      continue;
    }
    threads.union(a.seg.id, b.seg.id);
    if (l.relation === 'contradiction') contradictions.push([a.seg.id, b.seg.id]);
  }
  return { threads, contradictions };
}

function priorityOf(open: boolean, signals: Set<Signal>, flags: string[], injection: boolean): Priority {
  if (!open) return 'fyi';
  if (injection) return 'pending';
  if (signals.has('safety') || signals.has('compliance') || signals.has('guest_blocked') || signals.has('security_concern')) return 'act';
  if (signals.has('deadline') && (signals.has('money') || signals.has('follow_up') || signals.has('approval_needed'))) return 'act';
  if (signals.has('approval_needed') && signals.has('money')) return 'act';
  if (signals.has('money') && signals.has('follow_up')) return 'act';
  if (signals.has('awareness_only') && flags.length === 0) return 'fyi';
  return 'pending';
}

function nextStepOf(open: boolean, priority: Priority, signals: Set<Signal>, flags: string[], injection: boolean): string {
  if (injection) return 'Review this note. Do not follow instructions written inside it.';
  if (flags.some((f) => f.includes('Conflicting'))) return 'Compare the conflicting entries and confirm the facts before acting.';
  if (!open) return 'No action unless a later check finds the issue still open.';
  if (signals.has('safety')) return 'Act on the safety issue described in the source before routine work.';
  if (signals.has('guest_blocked')) return 'Restore access or keep the room unavailable until the source issue is fixed.';
  if (signals.has('compliance')) return 'Complete the compliance step described in the source.';
  if (signals.has('approval_needed') && signals.has('money')) return 'Get approval before taking the money action described in the source.';
  if (signals.has('money')) return 'Settle or investigate the money issue described in the source.';
  if (priority === 'pending') return 'Review the source and decide the next action this morning.';
  return 'Review the source and act on the outstanding issue this morning.';
}

function amountsIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:[$€£¥]|\b(?:SGD|USD|EUR|GBP|MYR|IDR|AUD|JPY|CNY|HKD|THB|INR|RM|Rp)\b)\s*(\d+(?:[.,]\d+)?)/gi)) {
    out.add(m[1]!.replace(',', ''));
  }
  return out;
}

function sameFacts(source: string, translation: string): boolean {
  const rooms = (text: string) => [...text.matchAll(/\b\d{2,4}\b/g)].map((m) => m[0]).filter((n) => !/^(19|20)\d\d$/.test(n));
  const srcRooms = new Set(rooms(source));
  const trRooms = new Set(rooms(translation));
  for (const r of srcRooms) if (!trRooms.has(r)) return false;
  for (const r of trRooms) if (!srcRooms.has(r)) return false;
  const srcAmt = amountsIn(source);
  const trAmt = amountsIn(translation);
  for (const a of srcAmt) if (!trAmt.has(a)) return false;
  for (const a of trAmt) if (!srcAmt.has(a)) return false;
  return true;
}

function checkedTranslation(seg: Segment, a: EntryAnalysis | undefined, flags: Set<string>): string | undefined {
  if (!NON_ENGLISH.test(seg.text)) return undefined;
  const translation = a?.translation?.trim();
  if (!translation) {
    flags.add('No English translation; read the original.');
    return undefined;
  }
  if (!sameFacts(seg.text, translation)) {
    flags.add('Translation omitted; rooms or amounts did not match the source.');
    return undefined;
  }
  return translation;
}

function excerpt(e: Entry, translation: string | undefined): string {
  const text = e.seg.text.trim();
  return translation ? `${text}\nEnglish translation: ${translation}` : text;
}

function composeText(thread: Entry[], roomLabel: string | null, guest: string | null, translations: Map<string, string>): string {
  const label = [roomLabel, guest].filter(Boolean).join(' · ');
  const last = excerpt(thread[thread.length - 1]!, translations.get(thread[thread.length - 1]!.seg.id));
  const history = thread.slice(0, -1).map((e, i) => {
    const when = e.seg.shift ? ` (shift ending ${e.seg.shift})` : '';
    return `${i === 0 ? 'Originally' : 'Then'}${when}: ${excerpt(e, translations.get(e.seg.id))}`;
  });
  const body = [last, ...history].join('\n');
  return label ? `${label}: ${body}` : body;
}

/** Rooms a thread covers when it spans more than one. */
function spannedRooms(thread: Entry[]): string[] {
  const primaries = new Set(thread.map((e) => primaryRoom(e.seg)).filter((r): r is string => !!r));
  const last = thread[thread.length - 1]!.seg;
  const lastRooms = roomsIn(last);
  const shared = new Set<string>(primaries);
  for (const e of thread.slice(0, -1)) for (const r of roomsIn(e.seg)) if (lastRooms.has(r)) shared.add(r);
  if (primaries.size > 1) return [...shared].sort();
  if (!primaryRoom(last) && shared.size > 1 && primaries.size > 0) return [...shared].sort();
  return [];
}

const P_ORDER: Record<Priority, number> = { act: 0, pending: 1, fyi: 2 };
const S_ORDER: Record<State, number> = { still_open: 0, new_tonight: 1, newly_resolved: 2, resolved_earlier: 3 };

export function reconcile(req: HandoverRequest, segments: Segment[], analysis: ReturnType<typeof validateAnalysis>, ctx: LogContext = {}): Handover {
  const warnings: string[] = [];
  const byId = new Map(analysis.entries.map((e) => [e.id, e]));
  const entries = new Map<string, Entry>();
  const omitted: string[] = [];
  for (const seg of segments) {
    const e = analyzeEntry(seg, byId.get(seg.id));
    if (isDroppableContext(e)) { omitted.push(seg.id); continue; }
    entries.set(seg.id, e);
  }
  if (omitted.length) log('info', 'context_omitted', { ...ctx, ids: omitted });

  const missing = segments.filter((s) => !byId.has(s.id)).map((s) => s.id);
  if (missing.length) {
    warnings.push(`${missing.length} entr${missing.length === 1 ? 'y was' : 'ies were'} not classified and need manual review: ${missing.join(', ')}.`);
    log('warn', 'entries_unclassified', { ...ctx, ids: missing, reason: 'missing_from_model_output' });
  }
  if (segments.some((s) => s.kind === 'log' && !s.shift)) {
    warnings.push('The free-text log has no identifiable date; its entries could not be placed on a shift.');
    log('warn', 'undated_log', { ...ctx, reason: 'no_dated_heading' });
  }
  if (!segments.some((s) => s.shift === req.morningDate)) {
    warnings.push(`No entries were recorded for the shift ending ${req.morningDate}; verify the feed.`);
  }

  const { threads, contradictions } = linkEntries(entries, analysis.links, ctx);
  const groups = new Map<string, Entry[]>();
  for (const e of entries.values()) {
    const r = threads.find(e.seg.id);
    groups.set(r, [...(groups.get(r) ?? []), e]);
  }

  const sources: Record<string, Source> = Object.create(null);
  const translations = new Map<string, string>();
  const addSource = (s: Segment) => {
    const translation = translations.get(s.id);
    sources[s.id] = {
      text: s.text, kind: s.kind, timestamp: s.timestamp, shift: s.shift,
      ...(translation ? { translation } : {}),
      ...(s.kind === 'event' ? { type: s.type, status: s.status, room: s.room, guest: s.guest } : {}),
    };
  };

  const items: (HandoverItem & { at: number })[] = [];
  for (const thread of groups.values()) {
    thread.sort((x, y) => x.seg.at - y.seg.at);
    const first = thread[0]!;
    const last = thread[thread.length - 1]!;
    const ids = new Set(thread.map((e) => e.seg.id));
    const flags = new Set<string>();

    let open = last.status === 'open';
    for (const e of thread) {
      const translation = checkedTranslation(e.seg, e.a, e.flags);
      if (translation) translations.set(e.seg.id, translation);
    }
    for (const [x, y] of contradictions) {
      if (!ids.has(x)) continue;
      flags.add(`Conflicting entries: ${x} and ${y}.`);
      const later = entries.get(y)!;
      if (last === later || last.status !== 'resolved') open = true;
    }
    const settled = thread.find((e) => SETTLED.test(e.seg.text));
    const disputed = thread.find((e) => DISPUTED.test(e.seg.text));
    if (settled && disputed && settled !== disputed) {
      flags.add(`Conflicting entries: ${settled.seg.id} and ${disputed.seg.id}.`);
      open = true;
    }

    const openedTonight = first.seg.shift === req.morningDate;
    const touchedTonight = last.seg.shift === req.morningDate;
    let state: State;
    if (!open) state = openedTonight ? 'new_tonight' : touchedTonight ? 'newly_resolved' : 'resolved_earlier';
    else state = openedTonight ? 'new_tonight' : 'still_open';

    if (state === 'resolved_earlier') {
      // Keep older resolved threads only when something about them needs a second look.
      const notable = thread.some((e) => e.flags.size > 0);
      if (!notable) continue;
    }

    for (const e of thread) {
      const current = e === last || open;
      for (const f of e.flags) {
        if (current || e === last) flags.add(thread.length > 1 ? `${e.seg.id}: ${f}` : f);
      }
      if (open && (e === last || thread.length === 1)) {
        const d = dateNotes(e.seg, req.hotel.timezone);
        if (d.ambiguous) flags.add('Ambiguous relative date; confirm with the source.');
        for (const n of d.notes) flags.add(n);
      }
      for (const r of e.related) {
        if (!ids.has(r)) flags.add(`Possibly related to ${r}; kept separate because the link is uncertain.`);
      }
    }

    const signals = new Set<Signal>(last.signals);
    if (open && !last.injection) {
      for (const e of thread) for (const s of e.signals) if (s === 'safety' || s === 'compliance') signals.add(s);
    }
    const flagList = [...flags];
    let priority = priorityOf(open, signals, flagList, last.injection);
    if (!open && state === 'resolved_earlier') priority = 'fyi';
    const nextStep = nextStepOf(open, priority, signals, flagList, last.injection);

    const spanned = thread.length > 1 ? spannedRooms(thread) : [];
    const room = spanned.length ? null : thread.map((e) => e.seg.room).find(Boolean) ?? (thread.map((e) => primaryRoom(e.seg)).find(Boolean) ?? null);
    const guest = spanned.length ? null : thread.map((e) => e.seg.guest).find(Boolean) ?? null;
    const roomLabel = spanned.length ? `Rooms ${spanned.join(', ')}` : room ? `Room ${room}` : null;
    const refs = thread.map((e) => e.seg.id);
    const related = [...new Set(thread.flatMap((e) => [...e.related]))].filter((r) => !ids.has(r));
    for (const e of thread) addSource(e.seg);
    for (const r of related) addSource(entries.get(r)!.seg);

    items.push({ text: composeText(thread, roomLabel, guest, translations), nextStep, priority, state, refs, flags: flagList, related, room, guest, at: last.seg.at });
    log('info', 'item_built', { ...ctx, refs, state, priority, signals: [...signals], flags: flagList.length });
  }

  items.sort((a, b) => P_ORDER[a.priority] - P_ORDER[b.priority] || S_ORDER[a.state] - S_ORDER[b.state] || b.at - a.at);
  const result: Handover = {
    morningDate: req.morningDate,
    items: items.map(({ at: _, ...i }) => i),
    sources,
    warnings,
  };
  assertGrounded(result, segments);
  return result;
}

export function assertGrounded(h: Handover, segments: Segment[]) {
  const byId = new Map(segments.map((s) => [s.id, s.text]));
  for (const item of h.items) {
    if (!item.refs.length) throw new GenerationError('ungrounded_item', 500);
    for (const r of item.refs) {
      const src = h.sources[r];
      if (!src || byId.get(r) !== src.text) throw new GenerationError('ungrounded_item', 500);
    }
    if (!item.refs.some((r) => item.text.includes(h.sources[r]!.text.trim()))) throw new GenerationError('ungrounded_item', 500);
  }
}

function cacheKey(req: HandoverRequest): string {
  return createHash('sha256').update(JSON.stringify(req)).digest('hex');
}

export function makeGenerator(analyze: Analyzer): Generator {
  const handoverCache = new Map<string, Handover>();
  return async (req, ctx) => {
    const key = cacheKey(req);
    const cached = handoverCache.get(key);
    if (cached) {
      log('info', 'handover_cache_hit', { ...ctx });
      return cached;
    }
    if (req.events.length === 0 && !req.proseText.trim()) {
      log('warn', 'empty_feed', { ...ctx, reason: 'no_input' });
      return { morningDate: req.morningDate, items: [], sources: {}, warnings: ['No input received; verify the feed.'] };
    }
    const { segments, excluded } = buildSegments(req);
    log('info', 'segments_built', { ...ctx, segments: segments.length, excludedAfterCutoff: excluded });
    if (!segments.length) {
      return {
        morningDate: req.morningDate, items: [], sources: {},
        warnings: [`No entries exist up to the shift ending ${req.morningDate}; verify the feed.`],
      };
    }
    const analysis = validateAnalysis(await analyze(segments, ctx), segments);
    const result = reconcile(req, segments, analysis, ctx);
    if (handoverCache.size >= 50) handoverCache.delete(handoverCache.keys().next().value!);
    handoverCache.set(key, result);
    return result;
  };
}
