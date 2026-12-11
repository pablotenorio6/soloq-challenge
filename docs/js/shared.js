// Shared helpers for every page: constants, formatting, rank maths, Data Dragon images,
// the derived view of state.json and the data store (load, ?demo, periodic refresh hooks).
import { DDRAGON, champName, champImg, champByKey, profileIconUrl, resolveVersion, loadSet } from './ddragon.js';

/* ---------- constantes ---------- */
export const TIERS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
export const TIER_ES = {
  IRON: 'Hierro', BRONZE: 'Bronce', SILVER: 'Plata', GOLD: 'Oro', PLATINUM: 'Platino', EMERALD: 'Esmeralda',
  DIAMOND: 'Diamante', MASTER: 'Maestro', GRANDMASTER: 'Gran Maestro', CHALLENGER: 'Aspirante',
};
export const TIER_SHORT = { IRON: 'Hierro', BRONZE: 'Bronce', SILVER: 'Plata', GOLD: 'Oro', PLATINUM: 'Plat', EMERALD: 'Esme', DIAMOND: 'Diam' };
export const DIVS = ['IV', 'III', 'II', 'I'];
export const MASTER_FLOOR = 2800; // 7 ligas x 400 puntos
export const POS_ES = { TOP: 'Top', JUNGLE: 'Jungla', MIDDLE: 'Mid', BOTTOM: 'ADC', UTILITY: 'Support' };
export const MULTI_ES = { 2: 'Doble', 3: 'Triple', 4: 'Cuádruple', 5: 'Pentakill' };
export { DDRAGON };
export const DEMO = new URLSearchParams(location.search).has('demo');
export const REFRESH_MS = 5 * 60 * 1000;
// While the collector runs in its fast lane (someone in a soloQ game: state.json → meta.cadence
// "fast", a pass every 2-3 min), the open page asks for new data every minute instead.
export const REFRESH_FAST_MS = 60 * 1000;
export const refreshMs = () => (store.state?.meta?.cadence === 'fast' ? REFRESH_FAST_MS : REFRESH_MS);
export const MIN_GAMES = 5;
// LP medios por partida mientras no haya lecturas suficientes para medirlos en cada jugador.
const DEFAULT_GAIN = 24;
const DEFAULT_LOSS = 22;

/* ---------- utilidades ---------- */
export const $ = (s, r = document) => r.querySelector(s);
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const sum = (arr, k) => arr.reduce((s, x) => s + (Number(x[k]) || 0), 0);
export const pct = x => `${Math.round(x * 100)}%`;
export const sign = n => (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n);
export const dirOf = n => (n > 0 ? 'up' : n < 0 ? 'down' : 'flat');
export const fmtDate = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' });
export const fmtDateTime = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function ago(ms) {
  const s = (Date.now() - ms) / 1000;
  if (s < 0) return 'ahora';
  if (s < 60) return 'ahora mismo';
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'ayer' : `hace ${d} días`;
}

// Link to a player's page; the key is the lowercase Riot ID, which contains '#'.
export const playerHref = p => `#/jugador/${encodeURIComponent(String(p.key || '').toLowerCase())}`;

/* ---------- links between pages ---------- */
// Every player name, champion and role on the site links somewhere: a player to their page, a
// champion or role to the history filtered by it (and by the player when there is one in context).
export function historyHref(f = {}) {
  const q = new URLSearchParams();
  if (f.jugador) q.set('jugador', String(f.jugador).toLowerCase());
  if (f.campeon) q.set('campeon', f.campeon);
  if (f.rol) q.set('rol', f.rol);
  if (f.resultado) q.set('resultado', f.resultado);
  const qs = q.toString();
  return `#/partidas${qs ? `?${qs}` : ''}`;
}
export const champHref = (champion, key = '') => historyHref({ jugador: key, campeon: champion });
export const roleHref = (role, key = '') => historyHref({ jugador: key, rol: role || 'NONE' });
// <a> to a player's page, in their colour; inner is already-escaped HTML (defaults to the name).
export function playerLink(p, inner = null, cls = '') {
  if (!p) return inner ?? '';
  // An avatar link sits next to the name link to the same page: keep it out of the tab order and the reading.
  const twin = /(av-link|live-av)/.test(cls) ? ' tabindex="-1" aria-hidden="true"' : '';
  return `<a class="plink${cls ? ` ${cls}` : ''}" href="${playerHref(p)}" style="--c:${p.color}"${twin}>${inner ?? esc(p.name)}</a>`;
}
export function champLink(champion, key = '', text = null) {
  if (!champion) return esc(text ?? '');
  const name = text ?? champName(champion);
  return `<a class="clink" href="${esc(champHref(champion, key))}" title="${esc(`Partidas con ${name}`)}">${esc(name)}</a>`;
}
export function roleLink(role, key = '') {
  const label = POS_ES[role] || 'Sin rol';
  return `<a class="clink" href="${esc(roleHref(role, key))}" title="${esc(`Partidas de ${label}`)}">${esc(label)}</a>`;
}
// Replaces the current URL without a new history entry, keeping the router's state (scroll memory).
export function replaceHash(hash) {
  history.replaceState(history.state, '', hash);
}
// Quiet loading placeholder: a short text and a few shimmering bars (static with reduced motion).
export function loadingHtml(text = 'Cargando…', bars = 3) {
  return `<div class="loading" role="status"><p>${esc(text)}</p>${'<span class="skel"></span>'.repeat(bars)}</div>`;
}

/* ---------- rangos ---------- */
export function tierIdx(t) { return TIERS.indexOf(String(t || '').toUpperCase()); }

// Escala lineal: Hierro IV 0 LP = 0, cada división 100, cada liga 400; Master+ = 2800 + LP.
export function score(r) {
  if (!r) return null;
  const t = tierIdx(r.tier);
  if (t < 0) return null;
  const lp = Number(r.lp) || 0;
  if (t >= 7) return MASTER_FLOOR + lp;
  return t * 400 + Math.max(0, DIVS.indexOf(r.division)) * 100 + lp;
}
export function rankName(r) {
  if (!r) return 'Sin clasificar';
  return tierIdx(r.tier) >= 7 ? TIER_ES[r.tier] : `${TIER_ES[r.tier]} ${r.division}`;
}
export function rankFull(r) { return r ? `${rankName(r)} · ${r.lp} LP` : 'Sin clasificar'; }
export function scoreName(s) {
  if (s >= MASTER_FLOOR) return `Master+ · ${s - MASTER_FLOOR} LP`;
  const t = Math.floor(s / 400), d = Math.floor((s % 400) / 100);
  return `${TIER_ES[TIERS[t]]} ${DIVS[d]} · ${s % 100} LP`;
}
function rankFromScore(s) {
  if (s >= MASTER_FLOOR) return { tier: 'MASTER', division: 'I', lp: s - MASTER_FLOOR };
  return { tier: TIERS[Math.floor(s / 400)], division: DIVS[Math.floor((s % 400) / 100)], lp: s % 100 };
}
export function tierAt(s) { return s >= MASTER_FLOOR ? 'MASTER' : TIERS[Math.floor(s / 400)]; }
export function tierClass(t) { const i = tierIdx(t); return 't-' + (i >= 0 ? TIERS[i].toLowerCase() : 'none'); }

/* ---------- data store ---------- */
// demoShift: milliseconds added to every demo date (0 with real data); pages that read other
// demo files (stats.json, matches/) add it to their timestamps too.
export const store = { state: null, view: null, ddVersion: null, error: null, demoShift: 0 };
const listeners = new Set();
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function notify() { for (const fn of listeners) fn(store); }

// Rebuilds the derived view (time-dependent: countdown, "hace X min") and repaints.
export function recompute() {
  if (store.state) store.view = buildView(store.state);
  notify();
}

/* ---------- imágenes de Data Dragon ---------- */
// Champion names and icons live in ddragon.js; re-exported here for the existing pages.
export { champName, champImg };
// Riot's starter profile icons (ids 0-29, the grey helmet most accounts keep) read as a broken image
// at 54-90 px: those players, and anyone without an icon, get a monogram, their initial on their colour.
const STARTER_ICON_MAX = 29;
export function avatar(p, cls = '', style = '') {
  const name = (p.name || '?').trim() || '?';
  const id = Number(p.profileIconId);
  const url = p.profileIconId != null && Number.isFinite(id) && id > STARTER_ICON_MAX ? profileIconUrl(id) : '';
  if (!url) return `<span class="avatar mono ${cls}" style="--c:${p.color};${style}">${esc([...name][0].toUpperCase())}</span>`;
  // under the icon, the initials stay as the fallback of an image that fails to load
  return `<span class="avatar ${cls}" style="--c:${p.color};${style}">${esc(name.slice(0, 2).toUpperCase())}<img src="${url}" alt="" loading="lazy"></span>`;
}
document.addEventListener('error', e => {
  if (e.target instanceof HTMLImageElement) e.target.classList.add('broken');
}, true);

/* ---------- cálculo ---------- */
// LP medios por victoria y por derrota de un jugador. Riot no da los LP de cada partida, así que
// se miden entre lecturas consecutivas en las que solo cambió el contador de victorias o el de derrotas.
function lpRates(history) {
  const win = [], loss = [];
  for (let i = 1; i < history.length; i++) {
    const a = history[i - 1], b = history[i];
    const sa = score(a), sb = score(b);
    if (sa == null || sb == null) continue;
    const dw = (b.wins ?? 0) - (a.wins ?? 0), dl = (b.losses ?? 0) - (a.losses ?? 0), d = sb - sa;
    if (dw > 0 && dl === 0 && d > 0 && d / dw <= 60) for (let k = 0; k < dw; k++) win.push(d / dw);
    else if (dl > 0 && dw === 0 && d < 0 && -d / dl <= 60) for (let k = 0; k < dl; k++) loss.push(-d / dl);
  }
  const avg = arr => Math.round(arr.reduce((s, x) => s + x, 0) / arr.length);
  return {
    gain: win.length ? avg(win) : DEFAULT_GAIN,
    loss: loss.length ? avg(loss) : DEFAULT_LOSS,
    winSamples: win.length,
    lossSamples: loss.length,
  };
}

// "MMR" (estimado): media de la mediana de rango de sus últimas partidas (sin contar a los del reto;
// el recolector la guarda en cada partida como gameElo). Riot no da el MMR, esto es lo más parecido.
export const ELO_GAMES = 5; // RECENT en scripts/soloq/lobby.py
function estimatedElo(games) {
  const withElo = games.filter(m => Number.isFinite(m.gameElo)).slice(-ELO_GAMES);
  if (!withElo.length) return null;
  const score = Math.round(withElo.reduce((s, m) => s + m.gameElo, 0) / withElo.length);
  return { score, rank: rankFromScore(score), n: withElo.length };
}
// Rango al empezar el reto. Es exacto si hay una lectura anterior al inicio o un startRank en config.json.
// Si no, se parte de la primera lectura y se deshacen las partidas jugadas antes con los LP medios del jugador.
function baseline(p, start, games, rates) {
  if (p.startRank && score(p.startRank) != null) return { score: score(p.startRank), rank: p.startRank, exact: true, prior: [] };
  const hs = (p.history || []).filter(h => score(h) != null);
  const before = hs.filter(h => Date.parse(h.t) <= start);
  if (before.length) {
    const h = before[before.length - 1];
    return { score: score(h), rank: h, exact: true, prior: [] };
  }
  // Empezo sin rango: su punto de partida es el rango con el que se clasifico.
  if (p.unrankedAt && hs.length && Date.parse(hs[0].t) > Date.parse(p.unrankedAt)) {
    return { score: score(hs[0]), rank: hs[0], exact: true, prior: [], placed: Date.parse(hs[0].t) };
  }
  const anchor = hs[0] || (score(p.rank) != null ? { ...p.rank, t: new Date().toISOString() } : null);
  if (!anchor) return null;
  const prior = games.filter(g => g.end < Date.parse(anchor.t));
  if (!prior.length) return { score: score(anchor), rank: anchor, exact: true, prior };
  const net = prior.reduce((n, g) => n + (g.win ? rates.gain : -rates.loss), 0);
  const s = Math.max(0, score(anchor) - net);
  return { score: s, rank: rankFromScore(s), exact: false, prior };
}

function streaks(games) {
  let bestW = 0, bestL = 0, run = 0, prev = null;
  for (const g of games) {
    run = g.win === prev ? run + 1 : 1;
    prev = g.win;
    if (g.win) bestW = Math.max(bestW, run); else bestL = Math.max(bestL, run);
  }
  return { bestW, bestL, current: games.length ? { win: prev, n: run } : null };
}

function series(p, start, end, now) {
  const until = Math.min(now, end);
  if (!(until > start)) return [];
  const pts = [];
  if (p.base && !p.base.placed) {
    pts.push({ t: start, s: p.base.score, est: !p.base.exact });
    let s = p.base.score;
    for (const g of p.base.prior) {
      s += g.win ? p.rates.gain : -p.rates.loss;
      pts.push({ t: g.end, s, est: true });
    }
  }
  for (const h of p.history || []) {
    const t = Date.parse(h.t), s = score(h);
    if (s == null || t <= start || t > until) continue;
    pts.push({ t, s });
  }
  if (p.current != null) pts.push({ t: until, s: p.current });
  return pts;
}

export function champStats(games) {
  const m = new Map();
  for (const g of games) {
    const c = m.get(g.champion) || { champion: g.champion, games: 0, wins: 0, k: 0, d: 0, a: 0 };
    c.games++; if (g.win) c.wins++;
    c.k += g.kills; c.d += g.deaths; c.a += g.assists;
    m.set(g.champion, c);
  }
  return [...m.values()].sort((a, b) => b.games - a.games || b.wins - a.wins);
}

/* ---------- jugando ahora ---------- */
// state.json → live: who was in a game at the last collector pass (spectator-v5). The pass runs
// every 2-3 min while someone plays soloQ and every ~20 min otherwise, so the page says «visto hace X min» and drops entries older than LIVE_MAX_AGE.
export const LIVE_MAX_AGE = 30 * 60e3;
const QUEUE_ES = {
  420: 'soloQ', 440: 'flex', 400: 'normal', 430: 'normal', 490: 'normal', 480: 'partida rápida',
  450: 'ARAM', 1700: 'Arena', 1710: 'Arena', 0: 'personalizada', 900: 'URF', 1900: 'URF',
};
export const queueName = id => QUEUE_ES[id] ?? 'otra cola';

function liveByKey(st, now) {
  const out = new Map();
  for (const e of Array.isArray(st.live) ? st.live : []) {
    const seen = Date.parse(e?.seenAt);
    if (!e?.key || !Number.isFinite(seen) || now - seen > LIVE_MAX_AGE || seen - now > 5 * 60e3) continue;
    out.set(String(e.key).toLowerCase(), { ...e, seen });
  }
  return out;
}

// Never project the game minute more than this past the pass: the game may well be over by then.
const LIVE_MAX_PROJECTION = 10 * 60e3;

// Approximate game minute now: Riot's game time at the pass plus the time since (at most 10 min).
// null while loading.
export function liveMinute(e, now = Date.now()) {
  const since = Math.min(Math.max(0, now - e.seen), LIVE_MAX_PROJECTION);
  let s = Number.isFinite(e.gameLength) ? e.gameLength + since / 1000
    : e.gameStart ? (e.seen + since - Date.parse(e.gameStart)) / 1000 : null;
  if (s == null || !Number.isFinite(s) || s < 0) return null;
  return Math.max(1, Math.round(s / 60));
}

// Champion of a live entry (Riot sends only the numeric id): Data Dragon row, or null until it loads.
export const liveChamp = e => champByKey(e.championId);

export function buildView(st) {
  const ch = st.challenge || {};
  const start = Date.parse(ch.start), end = Date.parse(ch.end), now = Date.now();
  const live = liveByKey(st, now);
  const players = (st.players || []).map((p, i) => {
    const all = (p.matches || []).filter(m => m.end >= start && m.end <= end).sort((a, b) => a.end - b.end);
    const games = all.filter(m => !m.remake);
    const wins = games.filter(m => m.win).length;
    const k = sum(games, 'kills'), d = sum(games, 'deaths'), a = sum(games, 'assists');
    const minutes = sum(games, 'duration') / 60;
    const rates = lpRates(p.history || []);
    const current = score(p.rank);
    const base = baseline(p, start, games, rates);
    const out = {
      ...p, idx: i, color: `var(--p${i % 8})`, all, games, wins, losses: games.length - wins,
      wr: games.length ? wins / games.length : null,
      kda: games.length ? (k + a) / Math.max(1, d) : null,
      avg: games.length ? { k: k / games.length, d: d / games.length, a: a / games.length } : null,
      csm: minutes ? sum(games, 'cs') / minutes : null,
      vpm: minutes ? sum(games, 'vision') / minutes : null,
      dpm: minutes ? sum(games, 'damage') / minutes : null,
      streak: streaks(games),
      rates, current, base,
      elo: estimatedElo(games),
      delta: current != null && base ? current - base.score : null,
      deltaEst: !!base && !base.exact,
      baseLabel: !base ? '' : base.placed ? 'Inicio (al clasificarse)' : base.exact ? 'Inicio' : 'Inicio estimado',
      last: all.length ? all[all.length - 1].end : null,
      live: live.get(String(p.key || '').toLowerCase()) || null,
    };
    out.series = series(out, start, end, now);
    return out;
  });
  const order = [...players].sort((x, y) => (y.current ?? -1) - (x.current ?? -1) || y.wins - x.wins || x.idx - y.idx);
  order.forEach((p, i) => { p.pos = p.current != null ? i + 1 : null; });
  // Last place of the standings: the lowest ranked player, once at least two have a rank.
  const ranked = order.filter(p => p.pos != null);
  const lastPlace = ranked.length >= 2 ? ranked[ranked.length - 1] : null;
  const byMatch = new Map();
  for (const p of players) {
    for (const m of p.all) {
      if (!byMatch.has(m.id)) byMatch.set(m.id, []);
      byMatch.get(m.id).push({ p, team: m.team });
    }
  }
  return { challenge: ch, start, end, now, players, order, lastPlace, byMatch };
}

/* ---------- carga ---------- */
// En modo demo se desplazan las fechas para que el ejemplo parezca de hoy.
function shiftDemo(st) {
  const ref = Date.parse(st.meta?.updatedAt);
  if (!Number.isFinite(ref)) return st;
  const shift = Date.now() - 7 * 60e3 - ref;
  store.demoShift = shift;
  const move = s => new Date(Date.parse(s) + shift).toISOString();
  st.meta.updatedAt = move(st.meta.updatedAt);
  st.challenge.start = move(st.challenge.start);
  st.challenge.end = move(st.challenge.end);
  for (const p of st.players) {
    for (const h of p.history || []) h.t = move(h.t);
    for (const m of p.matches || []) m.end += shift;
  }
  for (const e of Array.isArray(st.live) ? st.live : []) {
    if (e.seenAt) e.seenAt = move(e.seenAt);
    if (e.gameStart) e.gameStart = move(e.gameStart);
  }
  return st;
}

let champsLoaded = false;
function loadChampions() {
  if (!store.ddVersion || champsLoaded) return;
  champsLoaded = true;
  loadSet('champion').then(set => { if (set) recompute(); else champsLoaded = false; }); // sin red se quedan los nombres internos
}

export const dataFile = () => (DEMO ? 'demo' : 'state');

// Reads state.json (or demo.json with ?demo). On the first failed load the error is kept
// in store.error so pages can explain it; later failures keep the last good data.
export async function load(first) {
  const file = dataFile();
  try {
    const res = await fetch(`data/${file}.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let st = await res.json();
    if (DEMO) st = shiftDemo(st);
    store.state = st;
    store.error = null;
    markReady();
  } catch (e) {
    if (first) { store.error = e; notify(); }
    return;
  }
  if (!store.ddVersion) store.ddVersion = await resolveVersion(store.state.meta?.ddragonVersion || null);
  recompute();
  loadChampions();
}

// Match files (stats.json, matches/, derived/, timelines/): the demo keeps its own copies under data/demo/.
export const matchData = name => (DEMO ? `demo/${name}` : name);

// Resolves once state.json (or demo.json) has loaded for the first time.
let markReady;
const ready = new Promise(res => { markReady = res; });
export const stateReady = () => ready;

// The collector v2 counts the stored matches in meta.matchFiles.stored; derive writes stats.json
// and derived/ in the same pass, once there is at least one. Without it (a site that hasn't run the
// new collector yet, or a pass with no key that stored nothing) there are no match files: pages
// show a friendly empty state instead of requesting files that would 404.
export const NO_MATCH_DATA = 'no-match-data';
export const NO_MATCH_DATA_TEXT = 'Aún no hay partidas descargadas. Irán apareciendo solas en las próximas actualizaciones (cada pocos minutos mientras alguien juega, cada 20 si no).';
export const matchFilesReady = () => DEMO || Number(store.state?.meta?.matchFiles?.stored) > 0;
export function noMatchDataError() {
  const e = new Error(NO_MATCH_DATA_TEXT);
  e.code = NO_MATCH_DATA;
  return e;
}
export const matchHref = id => `#/partida/${encodeURIComponent(id)}`;
export const fmtInt = new Intl.NumberFormat('es-ES');
export const fmtDur = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const playerByKey = key => store.view?.players.find(p => String(p.key || '').toLowerCase() === String(key || '').toLowerCase()) || null;

// Static JSON next to the page (rules.json and future files), cached per session.
const jsonCache = new Map();
export function loadJson(name) {
  if (!jsonCache.has(name)) {
    jsonCache.set(name, fetch(`data/${name}.json?t=${Date.now()}`, { cache: 'no-store' }).then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }).catch(e => { jsonCache.delete(name); throw e; }));
  }
  return jsonCache.get(name);
}
