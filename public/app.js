const out = document.getElementById('out');
const dateInput = document.getElementById('date');
const form = document.getElementById('picker');
let feed = null;
let seq = 0;

const GROUPS = [['act', 'Act now'], ['pending', 'Pending'], ['fyi', 'FYI']];
const STATES = { still_open: 'Still open', newly_resolved: 'Newly resolved', new_tonight: 'New tonight', resolved_earlier: 'Resolved earlier' };

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

async function json(url, init) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.reason || (body.issues && body.issues.join('; ')) || body.error || `HTTP ${res.status}`);
  return body;
}

function defaultMorning(events) {
  const latest = events.map((e) => e.timestamp).sort().pop();
  return latest ? latest.slice(0, 10) : new Date().toISOString().slice(0, 10);
}

function sourceView(id, src, prefix) {
  const box = el('div', 'source');
  const meta = [prefix, id, src.timestamp || (src.shift ? `shift ending ${src.shift}` : 'undated'), src.type, src.status, src.room && `room ${src.room}`, src.guest].filter(Boolean);
  box.append(el('div', 'meta', meta.join(' · ')), el('div', 'text', src.text));
  if (src.translation) box.append(el('div', 'translation', `English translation: ${src.translation}`));
  return box;
}

function render(h) {
  out.replaceChildren();
  for (const w of h.warnings) out.append(el('div', 'warning', w));
  if (!h.items.length && !h.warnings.length) out.append(el('p', null, 'No handover items for this morning.'));
  for (const [p, label] of GROUPS) {
    const items = h.items.filter((i) => i.priority === p);
    if (!items.length) continue;
    out.append(el('h2', null, `${label} (${items.length})`));
    for (const i of items) {
      const card = el('article', `item ${p}`);
      card.append(el('div', 'state', STATES[i.state] || i.state));
      if (i.nextStep) card.append(el('div', 'next', i.nextStep));
      card.append(el('div', 'text', i.text));
      if (i.flags && i.flags.length) {
        const ul = el('ul', 'flags');
        for (const f of i.flags) ul.append(el('li', null, f));
        card.append(ul);
      }
      const d = el('details');
      d.append(el('summary', null, `Source${i.refs.length > 1 ? 's' : ''} (${i.refs.length})`));
      for (const r of i.refs) d.append(sourceView(r, h.sources[r]));
      for (const r of i.related || []) d.append(sourceView(r, h.sources[r], 'Possibly related'));
      card.append(d);
      out.append(card);
    }
  }
}

async function load() {
  const mine = ++seq;
  out.replaceChildren(el('p', null, 'Loading handover…'));
  try {
    if (!feed) {
      feed = await json('/sample');
      document.getElementById('title').textContent = `${feed.hotel.name || feed.hotel.id} handover`;
      if (!dateInput.value) dateInput.value = defaultMorning(feed.events);
    }
    const h = await json('/handover', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...feed, morningDate: dateInput.value }),
    });
    if (mine === seq) render(h);
  } catch (err) {
    if (mine !== seq) return;
    const box = el('div', 'error', `Could not load the handover (${err.message}). `);
    const retry = el('button', null, 'Retry');
    retry.type = 'button';
    retry.addEventListener('click', load);
    box.append(retry);
    out.replaceChildren(box);
  }
}

form.addEventListener('submit', (e) => { e.preventDefault(); load(); });
dateInput.addEventListener('change', () => { if (dateInput.value) load(); });
load();
