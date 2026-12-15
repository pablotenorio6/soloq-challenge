// Pickem page (#/pickem). No database: until the deadline the page is a form that builds a short
// text with the bet encoded inside (one PICKEM line); the voter copies it and sends it to the group
// or privately to one of the organizers (Teno or Miguelo), who import the texts with
// scripts/import_picks.py into data/picks.json, incrementally and also before the deadline. Bets
// already imported are listed below the form (no points yet) with what the group picks most;
// after the deadline the page shows them all with live points.
//
// Data sources:
//   ?demo                    data/demo-picks.json, listed as received (add &pickem=cerrado to see the reveal)
//   data/pickem.json         { closesAt, revealed, players, categories }
//   data/picks.json          the imported bets; only fetched when `revealed` is true (import_picks.py
//                            sets it when it first writes picks.json), so no 404 before any import
//   data/stats.json          only after the deadline, for the categories that need it (MVPs)
//
// Bet line (parsed by scripts/import_picks.py; keep both sides in sync):
//   PICKEM:v2:<base64url of UTF-8 JSON {v, n, r, l, c, f, t, x}>:FIN
//   n voter name, r ranking (player names, first to last), l last place (name),
//   c category picks (player names, in the order of pickem.json categories), f optional trash talk
//   line (<= 80 characters), t epoch seconds when copied.
//   x (optional, added 09/12/2026, so v2 bets sent before it stay valid): the spicy part,
//   { s: spicy picks (names, in the order of pickem.json `spicy`), j: joker category id (x2),
//     w: league the winner reaches (one of WINNER_TIERS), o: name the trash talk is aimed at }.
//   v1 bets (with 1-vs-1 duels instead of categories) still import: their order and last place
//   count, their duels do not (the categories replaced them on 09/12/2026).
import { esc, store, DEMO, loadJson, rankName, sign, score, tierIdx, TIER_ES } from './shared.js';
import { keepUi } from './keep.js';
import { madridDay } from './stats.js';
import { loadStats } from './matches.js';

const ROUTE = 'pickem';
const DEFAULT_CLOSES_AT = '2026-12-13T23:59:59+01:00';
const FORCE_CLOSED = DEMO && new URLSearchParams(location.search).get('pickem') === 'cerrado';
const DRAFT_KEY = DEMO ? 'soloq-pickem-draft-demo' : 'soloq-pickem-draft';
const OTHER = '__other';
const ORGANIZERS = 'Teno o a Miguelo';

const QUOTE_MAX = 80;

// Scoring, explained on the page.
export const POINTS = { exact: 3, near: 1, last: 5, category: 2, spicy: 2, tier: 3, joker: 2 };
// «¿A qué liga llega el ganador?»: the tier of whoever is first when the challenge ends.
export const WINNER_TIERS = ['GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND'];
const WINNER_TIER_ES = { GOLD: 'Oro o menos', PLATINUM: 'Platino', EMERALD: 'Esmeralda', DIAMOND: 'Diamante o más' };
const tierBucket = tier => {
  const i = tierIdx(tier);
  if (i < 0) return null;
  return i <= tierIdx('GOLD') ? 'GOLD' : i >= tierIdx('DIAMOND') ? 'DIAMOND' : tier;
};

// Category metrics: value(view player, ctx) -> number (higher wins) or null while unknown.
// ctx = { climb: Map key -> places climbed since the pickem closed, stats: stats.json or null }.
const statOf = (ctx, p, k) => ctx.stats?.players?.[String(p.key || '').toLowerCase()]?.global?.[k] ?? null;
// Per-game rows of one player from stats.json (all the challenge games, remakes out).
const rowsOf = (ctx, p) => {
  const key = String(p.key || '').toLowerCase();
  if (!ctx.stats?.rows) return null;
  const out = [];
  for (const r of ctx.stats.rows) {
    if (r.remake) continue;
    const me = (r.players || []).find(x => x.key === key);
    if (me) out.push({ ...me, start: r.start });
  }
  return out;
};
const maxLossesInADay = rows => {
  const n = new Map();
  for (const r of rows) if (!r.win) { const d = madridDay(r.start); n.set(d, (n.get(d) || 0) + 1); }
  return n.size ? Math.max(...n.values()) : 0;
};
const comma = (v, n) => v.toFixed(n).replace('.', ',');
export const METRICS = {
  lp: { value: p => p.delta, fmt: v => `${sign(v)} LP` },
  games: { value: p => p.games?.length ?? null, fmt: v => `${v} partidas` },
  kda: { value: p => (p.games?.length ? p.kda : null), fmt: v => `KDA ${comma(v, 2)}` },
  dpm: { value: p => p.dpm ?? null, fmt: v => `${Math.round(v)} daño/min` },
  cspm: { value: p => p.csm ?? null, fmt: v => `${comma(v, 1)} CS/min` },
  mvp: { value: (p, ctx) => statOf(ctx, p, 'mvp'), fmt: v => `${v} MVP` },
  tilt: { value: p => (p.games?.length ? p.streak?.bestL ?? 0 : null), fmt: v => `${v} derrotas seguidas` },
  climb: { value: (p, ctx) => ctx.climb?.get(String(p.key || '').toLowerCase()) ?? null, fmt: v => `${sign(v)} puestos` },
  fall: { value: (p, ctx) => { const c = ctx.climb?.get(String(p.key || '').toLowerCase()); return c == null ? null : -c; }, fmt: v => `${sign(-v)} puestos` },
  // Spicy ones (higher value wins, so «fewest games» is the negative count).
  fewGames: { value: p => (p.games ? -p.games.length : null), fmt: v => `${-v} partidas` },
  maxDeaths: { value: (p, ctx) => { const r = rowsOf(ctx, p); return r?.length ? Math.max(...r.map(x => x.d || 0)) : null; }, fmt: v => `${v} muertes en una partida` },
  lossDay: { value: (p, ctx) => { const r = rowsOf(ctx, p); return r?.length ? maxLossesInADay(r) : null; }, fmt: v => `${v} derrotas en un día` },
  worstGame: { value: (p, ctx) => { const r = rowsOf(ctx, p)?.filter(x => x.score != null); return r?.length ? -Math.min(...r.map(x => x.score)) : null; }, fmt: v => `nota ${comma(-v, 1)}` },
};
// Revelation and flop need someone to actually move: nobody scores while the best value is 0.
const NEEDS_POSITIVE = new Set(['climb', 'fall']);

const fmtClose = new Intl.DateTimeFormat('es-ES', {
  weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid',
});
const fmtShort = new Intl.DateTimeFormat('es-ES', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid',
});

/* ---------- state ---------- */
let gen = 0;          // mount generation: stale async results are dropped
let model = null;     // { mode: 'loading'|'open'|'waiting'|'closed'|'error', closesAt, data, received, error, source }
let ranking = [];     // player keys in the order being edited
let touched = false; // the voter has reordered (or a draft was restored): keep their order

const mounted = root => root.dataset.route === ROUTE;

/* ---------- loading ---------- */
// Demo files carry fixed dates; move them so the example looks recent.
function shiftDemo(d) {
  const now = Date.now();
  const closesAt = FORCE_CLOSED ? now - 3 * 3600e3 : now + ((2 * 24 + 5) * 60 + 17) * 60e3;
  const stamps = (d.bets || []).map(x => Date.parse(x.votedAt)).filter(Number.isFinite);
  const latest = stamps.length ? Math.max(...stamps) : now;
  const shift = (FORCE_CLOSED ? closesAt - 2 * 3600e3 : now - 25 * 60e3) - latest;
  const move = x => ({ ...x, votedAt: new Date(Date.parse(x.votedAt) + shift).toISOString() });
  return { ...d, closesAt: new Date(closesAt).toISOString(), bets: (d.bets || []).map(move) };
}

async function fetchModel() {
  if (DEMO) {
    const d = shiftDemo(await loadJson('demo-picks'));
    return { mode: FORCE_CLOSED ? 'closed' : 'open', closesAt: Date.parse(d.closesAt), data: d, received: d.bets || [], source: 'demo' };
  }
  const cfg = await loadJson('pickem');
  const closesAt = Date.parse(cfg.closesAt || DEFAULT_CLOSES_AT);
  // picks.json only exists once the organizers have imported some bets (`revealed`),
  // so the page does not ask for it before (no 404 on every visit).
  let picks = null;
  if (cfg.revealed) {
    try { picks = await loadJson('picks'); } catch { picks = null; }
  }
  if (Date.now() < closesAt) return { mode: 'open', closesAt, data: cfg, received: picks?.bets || [] };
  if (!picks) return { mode: 'waiting', closesAt, data: cfg };
  return { mode: 'closed', closesAt: Date.parse(picks.closesAt) || closesAt, data: picks };
}

/* ---------- helpers ---------- */
function viewPlayer(key) {
  return store.view?.players.find(p => String(p.key || '').toLowerCase() === String(key || '').toLowerCase()) || null;
}
function colorOf(key, i) { return viewPlayer(key)?.color || `var(--p${i % 8})`; }
function nameOf(players, key) { return players.find(p => p.key === key)?.name || key; }
// Escaped name linked to the player's page (plain text if the key is not a challenge player).
function nameLink(players, key) {
  const name = esc(nameOf(players, key));
  return viewPlayer(key) ? `<a class="plink plain" href="#/jugador/${encodeURIComponent(String(key).toLowerCase())}">${name}</a>` : name;
}
function keyOf(players, name) { return players.find(p => p.name === name)?.key || null; }
// The players as chips: in standings order (like the tower and every other list of the six), each
// with its index in pickem.json (the fallback colour). Players not in the standings go last.
function chipOrder(players) {
  const pos = new Map((store.view?.order || []).map((p, i) => [String(p.key || '').toLowerCase(), i]));
  return players.map((p, i) => ({ p, i })).sort((a, b) => (pos.get(a.p.key) ?? 99) - (pos.get(b.p.key) ?? 99) || a.i - b.i);
}
// The form is drawn once (a repaint would lose the input): when the standings arrive after it,
// its chips move into standings order. A choice that is not a player keeps its end of the row.
function sortPills(root, players) {
  const pos = new Map((store.view?.order || []).map((p, i) => [String(p.key || '').toLowerCase(), i]));
  if (!pos.size) return;
  const keyOfPick = v => players.find(p => p.key === v || p.name === v)?.key;
  root.querySelectorAll('#pk-form .pk-pills:not(.pk-tiers)').forEach(box => {
    const kids = [...box.children];
    const rank = (el, i) => { const k = keyOfPick(el.querySelector('input')?.value); return pos.has(k) ? pos.get(k) : i === 0 ? -1 : 999; };
    const sorted = kids.map((el, i) => [rank(el, i), i, el]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
    if (sorted.some((el, i) => el !== kids[i])) box.append(...sorted);
  });
}

// The side column (how to vote, how it scores) is taller than many screens: it sticks by its
// bottom edge once that is in view, so no part of it is out of reach and the column never empties.
let sideObs = null;
function stickSide(root) {
  sideObs?.disconnect();
  const side = root.querySelector('.pk-side');
  if (!side || typeof ResizeObserver !== 'function') return;
  sideObs = new ResizeObserver(() => side.style.setProperty('--side-h', `${Math.ceil(side.offsetHeight)}px`));
  sideObs.observe(side);
}
function rankLine(key) {
  const p = viewPlayer(key);
  if (!p) return '';
  return p.pos ? `${p.pos}.º ahora · ${rankName(p.rank)}` : 'Sin clasificar';
}

function countdown(ms) {
  const left = Math.max(0, ms - Date.now());
  const m = Math.floor(left / 60e3);
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), min = m % 60;
  return `<span>${d}<small>d</small></span><span>${String(h).padStart(2, '0')}<small>h</small></span><span>${String(min).padStart(2, '0')}<small>min</small></span>`;
}

function maxPoints(players, cats, spicy = []) {
  return players.length * POINTS.exact + POINTS.last + cats.length * POINTS.category
    + spicy.length * POINTS.spicy + (spicy.length ? POINTS.tier + POINTS.joker : 0);
}

function scoringHtml(players, cats, spicy = []) {
  const n = players.length || 6;
  return `<ul class="pk-rules">
      <li><b>${POINTS.exact} puntos</b> por cada jugador que pongas en su puesto exacto y <b>${POINTS.near}</b> si te quedas a un puesto.</li>
      <li><b>${POINTS.last} puntos</b> si aciertas quién queda último y se come el castigo.</li>
      <li><b>${POINTS.category} puntos</b> por cada categoría acertada. Si hay empate en una categoría, puntúa quien eligió a cualquiera de los empatados.</li>
      ${spicy.length ? `<li>🌶️ <b>${POINTS.spicy} puntos</b> por cada picante acertado y <b>${POINTS.tier}</b> si aciertas a qué liga llega el ganador.</li>
      <li>🃏 <b>Comodín</b>: la categoría o el picante donde te la juegas puntúa el doble si aciertas y te quita ${POINTS.joker} si fallas.</li>` : ''}
      <li>Máximo: ${maxPoints({ length: n }, cats, spicy)} puntos. Gana quien más tenga al acabar el reto; si empatan, quien acierte más puestos exactos, y si sigue el empate, quien apostó antes.</li>
    </ul>
    <p class="hint">Revelación y decepción: quién sube o baja más puestos entre el cierre del pickem y el final del reto (si nadie se mueve, nadie puntúa). Daño, farm y KDA, de todas sus partidas del reto. Mientras dura el reto, los puntos se calculan con lo de ese momento. Quien aún no tiene rango cuenta detrás de los que sí lo tienen.</p>`;
}

/* ---------- the bet text (pure) ---------- */
function base64url(text) {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const cleanQuote = q => String(q || '').replace(/\s+/g, ' ').trim().slice(0, QUOTE_MAX);

// bet = { name, ranking: [keys], last: key, categories: { id: key }, quote,
//         spicy: { id: key }, joker: id, tier, quoteTo: key }; at = epoch ms.
export function betPayload(bet, players, cats, at = Date.now(), spicy = []) {
  const p = {
    v: 2,
    n: bet.name,
    r: bet.ranking.map(k => nameOf(players, k)),
    l: nameOf(players, bet.last),
    c: cats.map(c => nameOf(players, bet.categories[c.id])),
    t: Math.floor(at / 1000),
  };
  const f = cleanQuote(bet.quote);
  if (f) p.f = f;
  if (spicy.length) {
    p.x = { s: spicy.map(c => nameOf(players, bet.spicy?.[c.id])), j: bet.joker, w: bet.tier };
    if (f && bet.quoteTo) p.x.o = nameOf(players, bet.quoteTo);
  }
  return p;
}

export function betLine(payload) {
  return `PICKEM:v2:${base64url(JSON.stringify(payload))}:FIN`;
}

// What gets pasted in WhatsApp: readable lines first, the encoded line last.
export function betText(bet, players, cats, at = Date.now(), spicy = []) {
  const p = betPayload(bet, players, cats, at, spicy);
  const joker = [...cats, ...spicy].find(c => c.id === p.x?.j);
  return [
    `Pickem del reto soloQ: apuesta de ${p.n}`,
    ...p.r.map((name, i) => `${i + 1}. ${name}`),
    `Último: ${p.l}`,
    ...cats.map((c, i) => `${c.label}: ${p.c[i]}`),
    ...(p.x ? [
      ...spicy.map((c, i) => `🌶️ ${c.label}: ${p.x.s[i]}`),
      `🌶️ El ganador llega a: ${WINNER_TIER_ES[p.x.w] || p.x.w}`,
      ...(joker ? [`🃏 Comodín (x2 o -${POINTS.joker}): ${joker.label}`] : []),
    ] : []),
    ...(p.f ? [`🔥 «${p.f}»${p.x?.o ? ` → ${p.x.o}` : ''}`] : []),
    betLine(p),
  ].join('\n');
}

/* ---------- scoring (pure) ---------- */
// Current standings restricted to the pickem players: [key, ...] first to last.
function currentOrder(players) {
  const keys = new Set(players.map(p => p.key));
  const v = store.view;
  if (!v) return null;
  const order = v.order.map(p => String(p.key || '').toLowerCase()).filter(k => keys.has(k));
  return order.length === players.length ? order : null;
}

// Standings position of each player at time t, from their rank readings (same order rule as the
// live standings: rank score, then wins; unranked at that time go behind, in config order).
export function positionsAt(viewPlayers, t) {
  const at = viewPlayers.map(p => {
    const hs = (p.history || []).filter(h => Date.parse(h.t) <= t && score(h) != null);
    const h = hs[hs.length - 1];
    return { key: String(p.key || '').toLowerCase(), s: h ? score(h) : -1, wins: h?.wins ?? 0, idx: p.idx };
  });
  at.sort((x, y) => y.s - x.s || y.wins - x.wins || x.idx - y.idx);
  return new Map(at.map((x, i) => [x.key, i + 1]));
}

// Places climbed by each player between the pickem deadline and now (positive = went up).
function climbs(closesAt) {
  const v = store.view;
  if (!v || Date.now() < closesAt) return null;
  const before = positionsAt(v.players, closesAt);
  const out = new Map();
  v.order.forEach((p, i) => {
    const k = String(p.key || '').toLowerCase();
    if (before.has(k)) out.set(k, before.get(k) - (i + 1));
  });
  return out;
}

// Winners of a category among the pickem players: { winners: [keys], best, values } or { winners: null }.
export function categoryWinners(cat, players, ctx) {
  const m = METRICS[cat.metric];
  if (!m) return { winners: null };
  const values = new Map();
  for (const pl of players) {
    const p = viewPlayer(pl.key);
    const val = p ? m.value(p, ctx) : null;
    // A player without data (no games yet) is out of that category, not a blocker.
    if (val != null && Number.isFinite(val)) values.set(pl.key, val);
  }
  if (!values.size) return { winners: null, m };
  const best = Math.max(...values.values());
  if (NEEDS_POSITIVE.has(cat.metric) && !(best > 0)) return { winners: [], best, values, m };
  return { winners: [...values].filter(([, x]) => x === best).map(([k]) => k), best, values, m };
}

export function scoreBet(bet, players, cats, ctx = {}, spicy = []) {
  const order = currentOrder(players);
  const rows = bet.ranking.map((key, i) => {
    const actual = order ? order.indexOf(key) : -1;
    const off = actual < 0 ? null : Math.abs(actual - i);
    const pts = off === 0 ? POINTS.exact : off === 1 ? POINTS.near : 0;
    return { key, pos: i + 1, actual: actual < 0 ? null : actual + 1, off, pts };
  });
  const lastKey = store.view?.lastPlace ? String(store.view.lastPlace.key || '').toLowerCase() : null;
  const last = { key: bet.last, actual: lastKey, pts: lastKey && lastKey === bet.last ? POINTS.last : 0 };
  const catRows = (isOld(bet) ? [] : cats).map(c => {
    const w = ctx.winners?.get(c.id) || categoryWinners(c, players, ctx);
    const pick = bet.categories?.[c.id];
    return { cat: c, pick, ...w, pts: w.winners && w.winners.includes(pick) ? POINTS.category : 0 };
  });
  // Spicy part: only for bets that carry it (v2 bets sent before 09/12 evening do not).
  const hasSpicy = Boolean(bet.spicy) && spicy.length > 0;
  const spicyRows = (hasSpicy ? spicy : []).map(c => {
    const w = ctx.winners?.get(c.id) || categoryWinners(c, players, ctx);
    const pick = bet.spicy?.[c.id];
    return { cat: c, pick, ...w, pts: w.winners && w.winners.includes(pick) ? POINTS.spicy : 0 };
  });
  const leader = currentOrder(players)?.[0];
  const nowTier = leader ? tierBucket(viewPlayer(leader)?.rank?.tier) : null;
  const tier = hasSpicy && bet.tier ? { pick: bet.tier, actual: nowTier, pts: nowTier && nowTier === bet.tier ? POINTS.tier : 0 } : null;
  // Joker: doubles the points of one category or spicy pick, or takes POINTS.joker away if it fails.
  let joker = null;
  if (hasSpicy && bet.joker) {
    const r = [...catRows, ...spicyRows].find(x => x.cat.id === bet.joker);
    if (r) {
      const decided = Boolean(r.winners && r.winners.length);
      joker = { cat: r.cat, decided, pts: !decided ? 0 : r.pts > 0 ? r.pts : -POINTS.joker };
    }
  }
  const orderPts = rows.reduce((s, r) => s + r.pts, 0);
  const catPts = catRows.reduce((s, r) => s + r.pts, 0);
  const spicyPts = spicyRows.reduce((s, r) => s + r.pts, 0) + (tier?.pts || 0) + (joker?.pts || 0);
  return {
    rows, last, cats: catRows, spicy: spicyRows, tier, joker, orderPts, catPts, spicyPts,
    exact: rows.filter(r => r.off === 0).length,
    total: orderPts + last.pts + catPts + spicyPts,
  };
}

// A bet sent with the first form (1-vs-1 duels): only its order and last place count.
const isOld = bet => Number(bet.version || 2) < 2 || !bet.categories;

/* ---------- what the group picks (pure) ---------- */
// For the last place and each category: the most picked player(s) and how many picked them;
// for the order: the average position of each player. Old bets count for order and last only.
export function consensus(bets, players, cats) {
  const top = (picks) => {
    const n = new Map();
    for (const k of picks) if (k) n.set(k, (n.get(k) || 0) + 1);
    if (!n.size) return null;
    const max = Math.max(...n.values());
    return { keys: [...n].filter(([, c]) => c === max).map(([k]) => k), count: max, of: picks.filter(Boolean).length };
  };
  const avgPos = players.map(p => {
    const pos = bets.map(b => b.ranking.indexOf(p.key)).filter(i => i >= 0);
    return { key: p.key, avg: pos.length ? pos.reduce((s, i) => s + i + 1, 0) / pos.length : null };
  }).filter(x => x.avg != null).sort((a, b) => a.avg - b.avg);
  const fresh = bets.filter(b => !isOld(b));
  // The bravest bet: the order farthest from the group's average order.
  const avgOf = new Map(avgPos.map((x, i) => [x.key, i]));
  const far = bets.map(b => ({ bet: b, d: b.ranking.reduce((s, k, i) => s + Math.abs(i - (avgOf.get(k) ?? i)), 0) }))
    .sort((a, b) => b.d - a.d);
  return {
    brave: bets.length >= 3 && far[0]?.d > 0 ? far[0] : null,
    order: avgPos,
    last: top(bets.map(b => b.last)),
    cats: cats.map(c => ({ cat: c, top: top(fresh.map(b => b.categories?.[c.id])) })),
  };
}

/* ---------- draft (localStorage) ---------- */
function loadDraft() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch { return null; }
}
function saveDraft(draft) {
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* private mode: no draft */ }
}

/* ---------- views ---------- */
function head(title, hint) {
  return `<div class="block-head"><h2 id="pk-h">${esc(title)}</h2>${hint ? `<p class="hint">${hint}</p>` : ''}</div>`;
}

function closeBox(closesAt, label) {
  return `<div class="pk-close">
      <div><div class="clock-label">${esc(label)}</div>
        <div class="clock-digits pk-digits" id="pk-count">${countdown(closesAt)}</div></div>
      <p>Cierre de apuestas: <b>${esc(fmtClose.format(closesAt))}</b> (hora de España).</p>
    </div>`;
}

function renderLoading(root) {
  root.innerHTML = `<section class="block" aria-labelledby="pk-h">${head('Pickem')}<p class="empty">Cargando…</p></section>`;
}

function renderError(root, e) {
  root.innerHTML = `<section class="block" aria-labelledby="pk-h">${head('Pickem')}
      <p class="empty">No se pudo cargar el pickem (${esc(e.message)}). Recarga la página en un momento.</p></section>`;
}

function renderWaiting(root) {
  const d = model.data;
  root.innerHTML = `<section class="block" aria-labelledby="pk-h">
      ${head('Pickem', `Votación cerrada el ${esc(fmtClose.format(model.closesAt))}.`)}
      <div class="pk-soon">
        <p class="pk-soon-title">Apuestas cerradas</p>
        <p>El destape sale en cuanto se carguen: aquí verás lo que apostó cada uno y cómo va la clasificación del pickem.</p>
      </div>
    </section>
    <section class="block" aria-labelledby="pk-score-h">
      <div class="block-head"><h2 id="pk-score-h">Cómo se puntúa</h2></div>
      ${scoringHtml(d.players || [], d.categories || [], d.spicy || [])}
    </section>`;
}

/* open: the form */
const pillsHtml = (players, name, extra = '') => `<div class="pk-pills">${extra}${chipOrder(players).map(({ p, i }) => `<label class="pk-pill" style="--c:${colorOf(p.key, i)}">
    <input type="radio" name="${esc(name)}" value="${esc(p.key)}"><span>${esc(p.name)}</span></label>`).join('')}</div>`;

function spicyHtml(players, cats, spicy) {
  if (!spicy.length) return '';
  return `<fieldset class="pk-set pk-spicy">
      <legend>🌶️ Picantes</legend>
      <p class="hint">Lo que nadie quiere ganar. ${POINTS.spicy} puntos cada uno.</p>
      <div class="pk-cats">${spicy.map(c => `<div class="pk-cat" role="radiogroup" aria-label="${esc(c.label)}">
          <p class="pk-cat-label">${esc(c.emoji || '')} ${esc(c.label)}${c.hint ? `<small>${esc(c.hint)}</small>` : ''}</p>
          ${pillsHtml(players, `sp-${c.id}`)}</div>`).join('')}
        <div class="pk-cat" role="radiogroup" aria-label="Liga del ganador">
          <p class="pk-cat-label">👑 ¿A qué liga llega el ganador?<small>El rango de quien acabe primero el 8 de enero. ${POINTS.tier} puntos.</small></p>
          <div class="pk-pills pk-tiers">${WINNER_TIERS.map(t => `<label class="pk-pill pk-pill-plain">
            <input type="radio" name="tier" value="${t}"><span>${esc(WINNER_TIER_ES[t])}</span></label>`).join('')}</div>
        </div>
      </div>
    </fieldset>
    <fieldset class="pk-set pk-joker">
      <legend>🃏 Comodín</legend>
      <p class="hint">Elige dónde te la juegas: esa categoría puntúa el doble si aciertas y te quita ${POINTS.joker} puntos si fallas.</p>
      <label class="fl pk-joker-fl"><select id="pk-joker" aria-label="Comodín">
        <option value="">Elige una categoría…</option>
        <optgroup label="Categorías">${cats.map(c => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join('')}</optgroup>
        <optgroup label="Picantes">${spicy.map(c => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join('')}</optgroup>
      </select></label>
    </fieldset>`;
}
function orderRows(players) {
  return ranking.map((key, i) => {
    const name = nameOf(players, key);
    const idx = players.findIndex(p => p.key === key);
    return `<li class="pk-row" style="--c:${colorOf(key, idx)}" data-key="${esc(key)}">
        <span class="pk-pos num">${i + 1}</span>
        <span class="pk-who"><b>${esc(name)}</b><small>${esc(rankLine(key))}</small></span>
        <span class="pk-moves">
          <button type="button" class="pk-move" data-move="-1" data-key="${esc(key)}" aria-label="Subir a ${esc(name)}" ${i === 0 ? 'disabled' : ''}>
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 13l6-6 6 6"/></svg></button>
          <button type="button" class="pk-move" data-move="1" data-key="${esc(key)}" aria-label="Bajar a ${esc(name)}" ${i === ranking.length - 1 ? 'disabled' : ''}>
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 7l6 6 6-6"/></svg></button>
        </span>
      </li>`;
  }).join('');
}

function stepsHtml() {
  return `<ol class="pk-steps">
      <li>Rellena tu apuesta.</li>
      <li>Pulsa <b>Copiar apuesta</b>: se copia un mensaje corto con tu apuesta dentro.</li>
      <li>Pégalo en el grupo o mándaselo por privado a ${ORGANIZERS}.</li>
    </ol>
    <p class="hint">No llega sola a la web: ${ORGANIZERS} la cargan y entonces sale aquí abajo. ¿Cambias de idea antes del cierre? Manda otra: vale la última. Los puntos, al cerrar.</p>`;
}

function renderOpen(root) {
  const d = model.data;
  const players = d.players || [];
  const cats = d.categories || [];
  const spicy = d.spicy || [];
  const draft = loadDraft();
  if (!ranking.length || ranking.length !== players.length) {
    const fromDraft = draft?.ranking?.map(n => keyOf(players, n));
    if (fromDraft && fromDraft.length === players.length && fromDraft.every(Boolean) && new Set(fromDraft).size === players.length) {
      ranking = fromDraft;
      touched = Boolean(draft.moved);
    } else {
      ranking = currentOrder(players) || players.map(p => p.key);
    }
  }
  const canShare = typeof navigator.share === 'function';
  root.innerHTML = `<section class="block" aria-labelledby="pk-h">
      ${head('Pickem', `Predice cómo acaba el reto: el orden final de los seis, quién queda último, ${cats.length} categorías${spicy.length ? ` y ${spicy.length + 1} picantes, con un comodín para jugártela` : ''}.`)}
      ${closeBox(model.closesAt, 'Cierra en')}
      <div class="pk-grid">
        <form id="pk-form" class="pk-form" novalidate>
          <fieldset class="pk-set">
            <legend>Quién apuesta</legend>
            <p class="hint">Tu nombre, tal y como quieres que salga en el destape.</p>
            <div class="pk-pills">${chipOrder(players).map(({ p, i }) => `<label class="pk-pill" style="--c:${colorOf(p.key, i)}">
                <input type="radio" name="who" value="${esc(p.name)}"><span>${esc(p.name)}</span></label>`).join('')}
              <label class="pk-pill pk-pill-other pk-pill-plain">
                <input type="radio" name="who" value="${OTHER}"><span>Otro</span></label></div>
            <input id="pk-other" class="pk-text" type="text" maxlength="30" autocomplete="nickname"
              placeholder="Escribe tu nombre" aria-label="Tu nombre" hidden>
          </fieldset>
          <fieldset class="pk-set">
            <legend>Orden final</legend>
            <p class="hint">Del primero al último el 8 de enero. Mueve a cada uno con las flechas.</p>
            <ol class="pk-order" id="pk-order">${orderRows(players)}</ol>
            <p class="sr-only" id="pk-live" aria-live="polite"></p>
          </fieldset>
          <fieldset class="pk-set">
            <legend>Último</legend>
            <p class="hint">Quién se come el castigo.</p>
            ${pillsHtml(players, 'last')}
          </fieldset>
          <fieldset class="pk-set">
            <legend>Categorías</legend>
            <p class="hint">Quién de los seis gana cada una al acabar el reto. Un toque en cada fila.</p>
            <div class="pk-cats">${cats.map(c => `<div class="pk-cat" role="radiogroup" aria-label="${esc(c.label)}">
                <p class="pk-cat-label">${esc(c.label)}${c.hint ? `<small>${esc(c.hint)}</small>` : ''}</p>
                ${pillsHtml(players, `cat-${c.id}`)}
              </div>`).join('')}</div>
          </fieldset>
          ${spicyHtml(players, cats, spicy)}
          <fieldset class="pk-set">
            <legend>🔥 Frase de beef <small>(opcional)</small></legend>
            <p class="hint">Sale con tu apuesta en el muro del beef para que la lean todos. Máximo ${QUOTE_MAX} caracteres.</p>
            <input id="pk-quote" class="pk-text" type="text" maxlength="${QUOTE_MAX}" autocomplete="off"
              placeholder="Tosta último y le saco 2.000 LP" aria-label="Frase de beef">
            ${spicy.length ? `<p class="hint pk-to-h">¿Para quién va?</p>
            ${pillsHtml(players, 'quoteTo', `<label class="pk-pill pk-pill-plain"><input type="radio" name="quoteTo" value="" checked><span>Para todos</span></label>`)}` : ''}
          </fieldset>
          <fieldset class="pk-set pk-send">
            <legend>Enviar</legend>
            <p class="hint">Copia tu apuesta y pégala en el grupo o mándasela a ${ORGANIZERS}.</p>
            <div class="pk-actions">
              <button type="submit" class="pk-btn" id="pk-copy">Copiar apuesta</button>
              ${canShare ? '<button type="button" class="pk-btn ghost" id="pk-share">Compartir</button>' : ''}
            </div>
            <p class="pk-msg" id="pk-msg" role="status" aria-live="polite"></p>
            <div class="pk-ticket-wrap" id="pk-ticket-wrap" hidden>
              <label class="pk-ticket-label" for="pk-ticket">Tu mensaje</label>
              <textarea id="pk-ticket" class="pk-ticket" readonly rows="12" spellcheck="false"></textarea>
            </div>
          </fieldset>
        </form>
        <aside class="pk-side" aria-label="Cómo se vota">
          <div class="pk-card"><h3 class="pk-side-h">Cómo se vota</h3>${stepsHtml()}</div>
          <div class="pk-card"><h3 class="pk-side-h">Cómo se puntúa</h3>${scoringHtml(players, cats, spicy)}</div>
        </aside>
      </div>
    </section>
    ${receivedHtml(model.received || [], players, cats, spicy)}`;
  restoreDraft(root, draft, players, cats, spicy);
  bindForm(root);
  stickSide(root);
}

function message(root, text, kind) {
  const el = root.querySelector('#pk-msg');
  if (!el) return;
  el.className = `pk-msg ${kind || ''}`;
  el.innerHTML = text;
}

function readForm(root, players, cats, spicy = []) {
  const form = root.querySelector('#pk-form');
  const who = form.querySelector('input[name="who"]:checked')?.value || null;
  const other = form.querySelector('#pk-other').value.replace(/\s+/g, ' ').trim();
  const name = who === OTHER ? other : who;
  const last = form.querySelector('input[name="last"]:checked')?.value || null;
  const picks = {};
  for (const c of cats) {
    const v = form.querySelector(`input[name="cat-${CSS.escape(c.id)}"]:checked`)?.value;
    if (v) picks[c.id] = v;
  }
  const quote = form.querySelector('#pk-quote').value;
  const sp = {};
  for (const c of spicy) {
    const v = form.querySelector(`input[name="sp-${CSS.escape(c.id)}"]:checked`)?.value;
    if (v) sp[c.id] = v;
  }
  const tier = form.querySelector('input[name="tier"]:checked')?.value || null;
  const joker = form.querySelector('#pk-joker')?.value || null;
  const quoteTo = form.querySelector('input[name="quoteTo"]:checked')?.value || null;
  return { who, other, name, ranking: [...ranking], last, categories: picks, quote, spicy: sp, tier, joker, quoteTo };
}

function draftOf(f, players) {
  return {
    who: f.who, other: f.other, moved: touched,
    ranking: f.ranking.map(k => nameOf(players, k)),
    last: f.last ? nameOf(players, f.last) : null,
    categories: Object.fromEntries(Object.entries(f.categories).map(([id, k]) => [id, nameOf(players, k)])),
    quote: f.quote,
    spicy: Object.fromEntries(Object.entries(f.spicy || {}).map(([id, k]) => [id, nameOf(players, k)])),
    tier: f.tier, joker: f.joker, quoteTo: f.quoteTo ? nameOf(players, f.quoteTo) : null,
  };
}

function restoreDraft(root, draft, players, cats, spicy = []) {
  if (!draft) return;
  const form = root.querySelector('#pk-form');
  if (draft.who) form.querySelectorAll('input[name="who"]').forEach(i => { i.checked = i.value === draft.who; });
  const other = form.querySelector('#pk-other');
  other.value = draft.other || '';
  other.hidden = draft.who !== OTHER;
  const last = draft.last && keyOf(players, draft.last);
  if (last) form.querySelectorAll('input[name="last"]').forEach(i => { i.checked = i.value === last; });
  for (const c of cats) {
    const k = draft.categories?.[c.id] && keyOf(players, draft.categories[c.id]);
    if (k) form.querySelectorAll(`input[name="cat-${CSS.escape(c.id)}"]`).forEach(i => { i.checked = i.value === k; });
  }
  form.querySelector('#pk-quote').value = draft.quote || '';
  const check = (name, value) => form.querySelectorAll(`input[name="${name}"]`).forEach(i => { i.checked = i.value === value; });
  for (const c of spicy) {
    const k = draft.spicy?.[c.id] && keyOf(players, draft.spicy[c.id]);
    if (k) check(`sp-${CSS.escape(c.id)}`, k);
  }
  if (draft.tier) check('tier', draft.tier);
  const joker = form.querySelector('#pk-joker');
  if (joker && draft.joker) joker.value = draft.joker;
  const to = draft.quoteTo && keyOf(players, draft.quoteTo);
  if (to) check('quoteTo', to);
}

function problem(f, cats, spicy = []) {
  if (!f.who) return 'Elige quién apuesta (o «Otro» y escribe tu nombre).';
  if (!f.name) return 'Escribe tu nombre en «Otro».';
  if (!f.last) return 'Elige quién queda último.';
  const missing = cats.filter(c => !f.categories[c.id]);
  if (missing.length) return `Elige a alguien en cada categoría (falta: ${missing[0].label}${missing.length > 1 ? ` y ${missing.length - 1} más` : ''}).`;
  const sMissing = spicy.filter(c => !f.spicy?.[c.id]);
  if (sMissing.length) return `Elige a alguien en cada picante (falta: ${sMissing[0].label}${sMissing.length > 1 ? ` y ${sMissing.length - 1} más` : ''}).`;
  if (spicy.length && !f.tier) return 'Elige a qué liga llega el ganador.';
  if (spicy.length && !f.joker) return 'Elige dónde pones el comodín.';
  return null;
}

async function copyText(text, ta) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try { ta.focus(); ta.select(); return document.execCommand('copy'); } catch { return false; }
  }
}

function bindForm(root) {
  const players = model.data.players || [];
  const cats = model.data.categories || [];
  const spicy = model.data.spicy || [];
  const form = root.querySelector('#pk-form');
  const list = root.querySelector('#pk-order');
  const wrap = root.querySelector('#pk-ticket-wrap');
  const ta = root.querySelector('#pk-ticket');
  const other = root.querySelector('#pk-other');

  // Any change after copying makes the copied text stale: hide it until the next copy.
  const changed = () => {
    saveDraft(draftOf(readForm(root, players, cats, spicy), players));
    if (!wrap.hidden) { wrap.hidden = true; message(root, 'Has cambiado la apuesta: vuelve a copiarla antes de mandarla.'); }
  };

  list.addEventListener('click', e => {
    const btn = e.target.closest('button[data-move]');
    if (!btn) return;
    const key = btn.dataset.key, step = Number(btn.dataset.move);
    const i = ranking.indexOf(key), j = i + step;
    if (i < 0 || j < 0 || j >= ranking.length) return;
    [ranking[i], ranking[j]] = [ranking[j], ranking[i]];
    touched = true;
    list.innerHTML = orderRows(players);
    // Keep the focus on the moved player so repeated taps keep moving it.
    const again = list.querySelector(`button[data-key="${CSS.escape(key)}"][data-move="${step}"]`);
    const focus = again && !again.disabled ? again : list.querySelector(`button[data-key="${CSS.escape(key)}"]:not([disabled])`);
    if (focus) focus.focus();
    const row = list.querySelector(`li[data-key="${CSS.escape(key)}"]`);
    if (row) { row.classList.remove('moved'); void row.offsetWidth; row.classList.add('moved'); }
    root.querySelector('#pk-live').textContent = `${nameOf(players, key)}, puesto ${j + 1}`;
    changed();
  });

  form.addEventListener('change', e => {
    if (e.target.name === 'who') {
      other.hidden = e.target.value !== OTHER;
      if (!other.hidden) other.focus();
    }
    changed();
  });
  other.addEventListener('input', changed);
  root.querySelector('#pk-quote').addEventListener('input', changed);

  const build = () => {
    const f = readForm(root, players, cats, spicy);
    const bad = problem(f, cats, spicy);
    if (bad) { message(root, esc(bad), 'bad'); return null; }
    saveDraft(draftOf(f, players));
    const text = betText(f, players, cats, Date.now(), spicy);
    // Show the whole message: grow the box to its content.
    ta.value = text;
    wrap.hidden = false;
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight + 2}px`;
    return text;
  };

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const text = build();
    if (!text) return;
    const ok = await copyText(text, ta);
    if (!mounted(root)) return;
    message(root, ok
      ? `<b>Apuesta copiada.</b> Pégala en el grupo o mándasela por privado a ${ORGANIZERS}.`
      : `No se pudo copiar solo: mantén pulsado el mensaje de abajo, cópialo y pégalo en el grupo o mándaselo a ${ORGANIZERS}.`,
    ok ? 'ok' : 'bad');
  });

  root.querySelector('#pk-share')?.addEventListener('click', async () => {
    const text = build();
    if (!text) return;
    try {
      await navigator.share({ text });
      if (mounted(root)) message(root, `<b>Listo.</b> Cuando ${ORGANIZERS} la carguen, sale aquí abajo.`, 'ok');
    } catch (err) {
      if (err?.name !== 'AbortError' && mounted(root)) message(root, 'No se pudo compartir: usa «Copiar apuesta».', 'bad');
    }
  });
}

/* open: bets already imported, without points until the deadline */
const quoteHtml = (bet, players) => (bet.quote ? `<p class="pk-quote">🔥 «${esc(bet.quote)}»${bet.quoteTo && players ? ` <span class="pk-to">→ ${nameLink(players, bet.quoteTo)}</span>` : ''}</p>` : '');
const jokerTag = (bet, id) => (bet.joker === id ? ' <span class="pk-joker-tag" title="Comodín: doble o nada">🃏 x2</span>' : '');
// Spicy lines of a received bet (no points yet).
function spicyLines(bet, players, spicy) {
  if (!bet.spicy || !spicy.length) return '';
  return spicy.map(c => `<li class="pk-sp"><span>🌶️ ${esc(c.label)}: <b>${nameLink(players, bet.spicy[c.id])}</b>${jokerTag(bet, c.id)}</span></li>`).join('')
    + (bet.tier ? `<li class="pk-sp"><span>👑 El ganador llega a: <b>${esc(WINNER_TIER_ES[bet.tier] || bet.tier)}</b></span></li>` : '');
}
const oldNote = bet => (isOld(bet) ? '<li class="pk-old">Apuesta antigua, con duelos: cuentan su orden y su último. Para las categorías, vuelve a votar.</li>' : '');

function receivedCard(bet, players, cats, spicy = []) {
  const rows = bet.ranking.map((key, i) => `<li class="pk-brow" style="--c:${colorOf(key, players.findIndex(p => p.key === key))}">
      <span class="pk-pos num">${i + 1}</span><b>${nameLink(players, key)}</b></li>`).join('');
  const catRows = isOld(bet) ? '' : cats.map(c => `<li><span>${esc(c.label)}: <b>${nameLink(players, bet.categories?.[c.id])}</b>${jokerTag(bet, c.id)}</span></li>`).join('');
  return `<article class="pk-bet">
      <header class="pk-bet-head"><h3>${esc(bet.label)}</h3></header>
      ${quoteHtml(bet, players)}
      <ol class="pk-blist">${rows}</ol>
      <ul class="pk-bextra">
        <li><span>Último: <b>${nameLink(players, bet.last)}</b></span></li>
        ${catRows}${spicyLines(bet, players, spicy)}${oldNote(bet)}
      </ul>
      <p class="pk-bmeta">Apostó el ${esc(fmtShort.format(Date.parse(bet.votedAt)))}</p>
    </article>`;
}

function consensusHtml(bets, players, cats, spicy = []) {
  if (bets.length < 2) return '';
  const c = consensus(bets, players, cats);
  const withSpicy = bets.filter(b => b.spicy);
  // consensus() reads bet.categories; spicy picks live in bet.spicy, so they are passed as categories.
  const asCats = withSpicy.map(b => ({ ranking: b.ranking, last: b.last, categories: b.spicy, version: 2 }));
  const spicyTop = consensus(asCats, players, spicy).cats;
  const who = t => t.keys.map(k => nameLink(players, k)).join(' / ');
  const line = (label, t) => (t ? `<li><span>${esc(label)}: <b>${who(t)}</b></span><small class="num">${t.count} de ${t.of}</small></li>` : '');
  return `<div class="pk-card pk-consensus"><h3 class="pk-side-h">Lo que dice el grupo</h3>
      <ol class="pk-blist">${c.order.map((x, i) => `<li class="pk-brow" style="--c:${colorOf(x.key, players.findIndex(p => p.key === x.key))}">
        <span class="pk-pos num">${i + 1}</span><b>${nameLink(players, x.key)}</b><small>puesto medio ${x.avg.toFixed(1).replace('.', ',')}</small></li>`).join('')}</ol>
      <ul class="pk-bextra">${line('Último', c.last)}${c.cats.map(x => line(x.cat.label, x.top)).join('')}${spicyTop.map(x => line(`🌶️ ${x.cat.label}`, x.top)).join('')}</ul>
      ${c.brave ? `<p class="hint pk-brave">🦁 La apuesta más valiente: <b>${esc(c.brave.bet.label)}</b>, la que más se aleja del orden del grupo.</p>` : ''}
    </div>`;
}

// Every trash talk line together, newest first: the group's wall.
function beefWall(bets, players) {
  const q = bets.filter(b => b.quote).sort((a, b) => Date.parse(b.votedAt) - Date.parse(a.votedAt));
  if (!q.length) return '';
  return `<div class="pk-card pk-wall"><h3 class="pk-side-h">🔥 Muro del beef</h3>
      <ul class="pk-wall-list">${q.map(b => `<li><p>«${esc(b.quote)}»</p><small><b>${esc(b.label)}</b>${b.quoteTo ? ` → ${nameLink(players, b.quoteTo)}` : ''}</small></li>`).join('')}</ul>
    </div>`;
}

function receivedHtml(bets, players, cats, spicy = []) {
  if (!bets.length) return '';
  const sorted = [...bets].sort((a, b) => Date.parse(a.votedAt) - Date.parse(b.votedAt));
  return `<section class="block" aria-labelledby="pk-recv-h">
      <div class="block-head"><h2 id="pk-recv-h">Apuestas recibidas (${bets.length})</h2>
        <p class="hint">Las que ya han cargado los organizadores. Los puntos empiezan a contar al cerrar las apuestas.</p></div>
      <div class="pk-bets">${beefWall(bets, players)}${consensusHtml(bets, players, cats, spicy)}${sorted.map(b => receivedCard(b, players, cats, spicy)).join('')}</div>
    </section>`;
}

/* closed: the reveal */
function mark(pts, pending) {
  if (pending) return '<span class="pk-mark pend" title="Aún sin decidir">·</span>';
  return pts > 0 ? `<span class="pk-mark hit">+${pts}</span>` : '<span class="pk-mark miss">0</span>';
}

function betCard(entry, players, i) {
  const { bet, s } = entry;
  const pending = !currentOrder(players);
  const rows = s.rows.map(r => {
    const idx = players.findIndex(p => p.key === r.key);
    const where = r.actual == null ? '' : r.off === 0 ? 'en su puesto' : `va ${r.actual}.º`;
    return `<li class="pk-brow ${r.off === 0 ? 'exact' : r.off === 1 ? 'near' : ''}" style="--c:${colorOf(r.key, idx)}">
        <span class="pk-pos num">${r.pos}</span><b>${nameLink(players, r.key)}</b>
        <small>${esc(where)}</small>${mark(r.pts, pending)}</li>`;
  }).join('');
  const lastPending = !s.last.actual;
  const catRows = s.cats.map(r => {
    const res = !r.winners ? '' : !r.winners.length ? 'nadie aún'
      : `va ${r.winners.map(k => nameOf(players, k)).join(' / ')}${r.m && r.best != null ? ` (${r.m.fmt(r.best)})` : ''}`;
    return `<li><span>${esc(r.cat.label)}: <b>${nameLink(players, r.pick)}</b>${jokerTag(bet, r.cat.id)} <small>${esc(res)}</small></span>${mark(r.pts, !r.winners)}</li>`;
  }).join('');
  const spRows = s.spicy.map(r => {
    const res = !r.winners ? '' : !r.winners.length ? 'nadie aún'
      : `va ${r.winners.map(k => nameOf(players, k)).join(' / ')}${r.m && r.best != null ? ` (${r.m.fmt(r.best)})` : ''}`;
    return `<li class="pk-sp"><span>🌶️ ${esc(r.cat.label)}: <b>${nameLink(players, r.pick)}</b>${jokerTag(bet, r.cat.id)} <small>${esc(res)}</small></span>${mark(r.pts, !r.winners)}</li>`;
  }).join('')
    + (s.tier ? `<li class="pk-sp"><span>👑 El ganador llega a: <b>${esc(WINNER_TIER_ES[s.tier.pick] || s.tier.pick)}</b> <small>${s.tier.actual ? `va ${esc(WINNER_TIER_ES[s.tier.actual])}` : ''}</small></span>${mark(s.tier.pts, !s.tier.actual)}</li>` : '')
    + (s.joker ? `<li class="pk-sp"><span>🃏 Comodín en <b>${esc(s.joker.cat.label)}</b></span>${s.joker.decided ? (s.joker.pts > 0 ? `<span class="pk-mark hit">+${s.joker.pts}</span>` : `<span class="pk-mark miss">${s.joker.pts}</span>`) : mark(0, true)}</li>` : '');
  return `<article class="pk-bet">
      <header class="pk-bet-head"><span class="pk-rank num">${i + 1}</span><h3>${esc(bet.label)}</h3>
        <span class="pk-total num">${s.total}<small> pts</small></span></header>
      ${quoteHtml(bet, players)}
      <ol class="pk-blist">${rows}</ol>
      <ul class="pk-bextra">
        <li><span>Último: <b>${nameLink(players, bet.last)}</b></span>${mark(s.last.pts, lastPending)}</li>
        ${catRows}${spRows}${oldNote(bet)}
      </ul>
      <p class="pk-bmeta">Apostó el ${esc(fmtShort.format(Date.parse(bet.votedAt)))}</p>
    </article>`;
}

let closedHtml = ''; // what renderClosed painted last
function renderClosed(root) {
  closedHtml = closedPage();
  root.innerHTML = closedHtml;
}
function closedPage() {
  const d = model.data;
  const players = d.players || [];
  const cats = d.categories || [];
  const spicy = d.spicy || [];
  const bets = d.bets || [];
  const v = store.view;
  const ended = v && Number.isFinite(v.end) && Date.now() >= v.end;
  const ctx = { climb: climbs(model.closesAt), stats: model.stats || null };
  ctx.winners = new Map([...cats, ...spicy].map(c => [c.id, categoryWinners(c, players, ctx)]));
  const entries = bets.map(bet => ({ bet, s: scoreBet(bet, players, cats, ctx, spicy) }))
    .sort((a, b) => b.s.total - a.s.total || b.s.exact - a.s.exact || Date.parse(a.bet.votedAt) - Date.parse(b.bet.votedAt));
  const max = maxPoints(players, cats, spicy);
  const order = currentOrder(players);
  const board = entries.map((e, i) => `<tr${i === 0 ? ' class="leader"' : ''}>
      <td class="pos">${i + 1}</td>
      <td><b>${esc(e.bet.label)}</b></td>
      <td class="r"><span class="big">${e.s.total}</span></td>
      <td class="pk-bar-cell"><span class="pk-bar" style="--w:${max ? (e.s.total / max * 100).toFixed(1) : 0}%"></span></td>
      <td class="r hide-sm">${e.s.orderPts}</td><td class="r hide-sm">${e.s.last.pts}</td><td class="r hide-sm">${e.s.catPts}</td>${spicy.length ? `<td class="r hide-sm">${e.s.spicyPts}</td>` : ''}
    </tr>`).join('');
  const lead = entries[0];
  const hint = ended
    ? `Resultado final. ${lead ? `Gana el pickem <b>${esc(lead.bet.label)}</b> con ${lead.s.total} puntos.` : ''}`
    : `Votación cerrada el ${esc(fmtClose.format(model.closesAt))}. Los puntos salen de la clasificación de ahora y cambian hasta el final del reto.`;
  const now = order ? `<div class="pk-card pk-now"><h3 class="pk-side-h">Así va el reto</h3>
      <ol class="pk-blist">${order.map((k, i) => `<li class="pk-brow" style="--c:${colorOf(k, players.findIndex(p => p.key === k))}">
        <span class="pk-pos num">${i + 1}</span><b>${nameLink(players, k)}</b><small>${esc(rankName(viewPlayer(k)?.rank))}</small></li>`).join('')}</ol>
      <p class="hint">Último ahora: <b>${v.lastPlace ? nameLink(players, String(v.lastPlace.key).toLowerCase()) : 'sin decidir'}</b></p></div>` : '';
  return `<section class="block" aria-labelledby="pk-h">
      ${head('Pickem', hint)}
      ${bets.length ? `<div class="table-scroll"><table class="board pk-board">
        <thead><tr><th>#</th><th>Quién</th><th class="r">Puntos</th><th><span class="sr-only">Barra</span></th>
          <th class="r hide-sm">Orden</th><th class="r hide-sm">Último</th><th class="r hide-sm">Categorías</th>${spicy.length ? '<th class="r hide-sm">Picantes</th>' : ''}</tr></thead>
        <tbody>${board}</tbody></table></div>` : '<p class="empty">Nadie llegó a apostar.</p>'}
    </section>
    ${bets.length ? `<section class="block" aria-labelledby="pk-bets-h">
      <div class="block-head"><h2 id="pk-bets-h">Las apuestas</h2><p class="hint">Lo que apostó cada uno, con lo que va sumando.</p></div>
      <div class="pk-bets">${now}${beefWall(bets, players)}${consensusHtml(bets, players, cats, spicy)}${entries.map((e, i) => betCard(e, players, i)).join('')}</div>
    </section>` : ''}
    <section class="block" aria-labelledby="pk-score-h">
      <div class="block-head"><h2 id="pk-score-h">Cómo se puntúa</h2></div>
      ${scoringHtml(players, cats, spicy)}
    </section>`;
}

function render(root) {
  if (!model || model.mode === 'loading') return renderLoading(root);
  if (model.mode === 'error') return renderError(root, model.error);
  if (model.mode === 'waiting') return renderWaiting(root);
  if (model.mode === 'open') return renderOpen(root);
  return renderClosed(root);
}

// Once closed there is no form to lose: the bets (when the organizers load them, or more of them) and
// the points come in by themselves. Repainted only when something on it changes.
function refreshClosed(root) {
  const mine = gen;
  const here = () => mine === gen && mounted(root);
  const draw = () => {
    const before = closedHtml;
    const html = model.mode === 'closed' ? closedPage() : null;
    if (html != null && html === before && root.querySelector('#pk-h')) return;
    keepUi(root, () => render(root));
  };
  fetchModel().then(m => {
    if (!here()) return;
    const isNew = m.mode !== model.mode || m.data !== model.data;
    if (isNew) { m.stats = model.stats; model = m; }
    if (model.mode === 'closed') loadStats().then(s => { if (here() && model.mode === 'closed') { model.stats = s; draw(); } }).catch(() => {});
    if (isNew || model.mode === 'closed') draw();
  }).catch(() => {});
}

export const pickemPage = {
  title: 'Pickem',
  mount(root) {
    const mine = ++gen;
    model = { mode: 'loading' };
    ranking = [];
    touched = false;
    render(root);
    fetchModel()
      .then(m => {
        if (mine !== gen || !mounted(root)) return;
        model = m;
        render(root);
        // Categories like MVPs come from stats.json: score them once it loads.
        if (m.mode === 'closed') {
          loadStats().then(st => { if (mine === gen && mounted(root) && model === m) { m.stats = st; renderClosed(root); } }).catch(() => {});
        }
      })
      .catch(e => { if (mine === gen && mounted(root)) { model = { mode: 'error', error: e }; render(root); } });
  },
  // Called after every data load and once a minute: never repaint the form (it would lose the input).
  update(root) {
    if (!model || model.mode === 'loading') return;
    if (model.mode !== 'open') return refreshClosed(root);
    const count = root.querySelector('#pk-count');
    if (count) count.innerHTML = countdown(model.closesAt);
    if (model.mode === 'open' && Date.now() >= model.closesAt && model.source !== 'demo') return this.mount(root);
    if (model.mode === 'open') {
      // Until the voter touches it, the order starts from the current standings (they may arrive later).
      const list = root.querySelector('#pk-order');
      const order = currentOrder(model.data.players || []);
      if (list && !touched && order && order.join() !== ranking.join()) {
        ranking = order;
        list.innerHTML = orderRows(model.data.players || []);
      }
      sortPills(root, model.data.players || []);
      // Fill the "N.º ahora" subtitles once the standings arrive.
      root.querySelectorAll('.pk-row').forEach(li => {
        const small = li.querySelector('.pk-who small');
        if (small) small.textContent = rankLine(li.dataset.key);
      });
    }
  },
  unmount() { gen++; sideObs?.disconnect(); sideObs = null; },
};
