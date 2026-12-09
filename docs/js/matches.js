// Match history (#/partidas): who is playing now, games per day, and every game of the challenge
// from stats.json `rows` (one row per match, newest first), without downloading each match.
// Filters by player, champion, role, result and date range, and the sort order, combine and live in
// the hash query (#/partidas?jugador=…&campeon=…&rol=…&resultado=…&desde=2026-12-08&hasta=…&orden=nota),
// so a filtered list can be shared and reloaded.
import {
  esc, store, DEMO, POS_ES, ago, champName, champImg, matchData, matchHref, playerHref, playerLink, champLink, roleLink,
  playerByKey, refreshMs, stateReady, matchFilesReady, noMatchDataError, NO_MATCH_DATA, replaceHash, loadingHtml,
} from './shared.js';
import { TZ, madridDay, gamesPerDay } from './stats.js';
import { liveStrip } from './live.js';
import { itemImg, loadSets } from './ddragon.js';

const PAGE = 25;
const dec = x => x.toFixed(1).replace('.', ',');
const RESULTS = { victoria: 'Victorias', derrota: 'Derrotas', remake: 'Remakes' };
// Sort orders: the value of a row for the order (the best matching entry of the row counts).
const kdaOf = e => (e.k + e.a) / Math.max(1, e.d);
const SORTS = {
  '': { label: 'Más nuevas' },
  antiguas: { label: 'Más antiguas' },
  nota: { label: 'Mejor nota', v: e => e.score ?? -1 },
  peornota: { label: 'Peor nota', v: e => (e.score == null ? -99 : -e.score) },
  kills: { label: 'Más kills', v: e => e.k },
  muertes: { label: 'Más muertes', v: e => e.d },
  kda: { label: 'Mejor KDA', v: kdaOf },
  dano: { label: 'Más daño', v: e => e.damage || 0 },
  oro15: { label: 'Más oro al 15 contra su rival', v: e => e.gd15 ?? -1e9 },
  pings: { label: 'Más pings', v: e => e.pings ?? -1 },
  interrogaciones: { label: 'Más «?» a su equipo', v: e => e.q ?? -1 },
  larga: { label: 'Más largas', row: r => r.duration },
  corta: { label: 'Más cortas', row: r => -r.duration },
};
const MULTI = { 2: 'Doble', 3: 'Triple', 4: 'Cuádruple', 5: 'PENTA' };
// a real calendar day (a hand-typed 2026-13-01 or 2026-02-31 is not one)
const isDay = x => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x || '')) return false;
  const t = Date.parse(`${x}T12:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === x;
};
const fmtDay = new Intl.DateTimeFormat('es-ES', { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ });
const fmtHour = new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const fmtDayEs = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', timeZone: TZ });
const dayLabel = ms => fmtDayEs.format(ms);

let shown = PAGE;
let filters = {};
let lastKey = '';
let liveHtml = '';
let daysSig = '';
let fOpen = false; // the folded filters were opened by hand (phone)
// «Ver más» opened in this history entry (kept with the router's own state).
const saveShown = () => history.replaceState({ ...(history.state || {}), shown }, '');

/* ---------- data ---------- */
// stats.json is rebuilt on every collector pass; it is fetched again at most every refreshMs().
const statsCache = { at: 0, promise: null };
export function loadStats() {
  if (!statsCache.promise || Date.now() - statsCache.at > refreshMs()) {
    statsCache.at = Date.now();
    const prev = statsCache.promise;
    statsCache.promise = stateReady()
      .then(() => {
        if (!matchFilesReady()) throw noMatchDataError();
        return fetch(`data/${matchData('stats')}.json?t=${Date.now()}`, { cache: 'no-store' });
      })
      .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .catch(e => { statsCache.promise = prev; statsCache.at = 0; if (prev) return prev; throw e; });
  }
  return statsCache.promise;
}

const resultOf = e => (e.remake ? 'remake' : e.win ? 'victoria' : 'derrota');

// Pure: one entry per challenge player in a row, with the row's remake flag; demo dates shifted.
export function entriesOf(rows, shift = 0) {
  return rows.map(r => ({
    ...r,
    start: r.start + shift,
    end: r.end + shift,
    entries: (r.players || []).map(e => ({ ...e, remake: r.remake })),
  }));
}

// Pure: does one entry pass the filters ({ jugador, campeon, rol, resultado })?
export function entryMatches(e, f) {
  if (f.jugador && String(e.key).toLowerCase() !== f.jugador) return false;
  if (f.campeon && e.champion !== f.campeon) return false;
  if (f.rol != null && f.rol !== '' && (e.role || 'NONE') !== f.rol) return false;
  if (f.resultado && resultOf(e) !== f.resultado) return false;
  return true;
}

// Entry filters (player, champion, role, result); the date range and the order apply to whole rows.
const ENTRY_KEYS = ['jugador', 'campeon', 'rol', 'resultado'];
const ALL_KEYS = [...ENTRY_KEYS, 'desde', 'hasta', 'orden'];
const entryActive = f => ENTRY_KEYS.some(k => f[k]);

function readFilters(query) {
  const f = {};
  const get = k => (query?.get(k) || '').trim();
  if (get('jugador')) f.jugador = get('jugador').toLowerCase();
  if (get('campeon')) f.campeon = get('campeon');
  if (get('rol')) f.rol = get('rol').toUpperCase();
  if (RESULTS[get('resultado')]) f.resultado = get('resultado');
  if (isDay(get('desde'))) f.desde = get('desde');
  if (isDay(get('hasta'))) f.hasta = get('hasta');
  if (SORTS[get('orden')] && get('orden')) f.orden = get('orden');
  return f;
}

// Pure: is the row inside the date range (Spanish days, both ends included)?
export function inRange(row, f) {
  if (!f.desde && !f.hasta) return true;
  const d = madridDay(row.end);
  return (!f.desde || d >= f.desde) && (!f.hasta || d <= f.hasta);
}

// Quick ranges: [label, desde, hasta] relative to today in Spain.
function quickRanges() {
  const today = madridDay(Date.now());
  const back = n => madridDay(Date.parse(`${today}T12:00:00Z`) - n * 864e5);
  return [['Todo', '', ''], ['Hoy', today, today], ['Ayer', back(1), back(1)], ['3 días', back(2), today], ['7 días', back(6), today]];
}

function writeFilters() {
  const q = new URLSearchParams();
  for (const k of ALL_KEYS) if (filters[k]) q.set(k, filters[k]);
  const qs = q.toString();
  replaceHash(`#/partidas${qs ? `?${qs}` : ''}`);
  saveShown();
}

/* ---------- jugando ahora ---------- */
function renderLive(root) {
  const box = root.querySelector('#ml-live');
  if (!box || !store.view) return;
  const html = liveStrip(store.view);
  if (html === liveHtml && box.innerHTML) return; // keep focus on a link through the minute repaint
  liveHtml = html;
  box.innerHTML = html;
}

/* ---------- partidas por día ---------- */
function renderDays(root) {
  const v = store.view;
  const block = root.querySelector('#days-block');
  if (!block || !v) return;
  const box = root.querySelector('#days'), legend = root.querySelector('#days-legend');
  const days = gamesPerDay(v);
  if (!days.length || !days.some(d => d.total)) { block.hidden = true; return; }
  const todayKey = madridDay(Date.now());
  const sig = `${todayKey}|${days.map(d => d.per.map(c => c.games).join(',')).join(';')}|${box.clientWidth < 560}`;
  if (sig === daysSig && box.innerHTML) return;
  daysSig = sig;
  block.hidden = false;
  legend.innerHTML = v.order.map(p => `<a class="legend-item" href="${playerHref(p)}" style="--c:${p.color}"><i></i>${esc(p.name)}</a>`).join('');
  const max = Math.max(...days.map(d => d.total));
  const narrow = (box.clientWidth || 800) < 560;
  const every = Math.max(1, Math.ceil(days.length / (narrow ? 5 : 10)));
  const cols = days.map((d, i) => {
    const segs = d.per.filter(c => c.games).map(c =>
      `<span style="height:${(c.games / max) * 100}%;--c:${c.p.color}"></span>`).join('');
    const who = d.per.filter(c => c.games).map(c => `${c.p.name} ${c.games}`).join(', ');
    const label = `${dayLabel(d.at)}: ${d.total} ${d.total === 1 ? 'partida' : 'partidas'}${who ? ` (${who})` : ''}`;
    return `<div class="day${d.day === todayKey ? ' is-today' : ''}" data-i="${i}" tabindex="0" aria-label="${esc(label)}"><div class="day-stack">${segs}</div>
      <span class="day-x">${i % every === 0 || d.day === todayKey ? esc(d.day === todayKey ? 'Hoy' : dayLabel(d.at)) : ''}</span></div>`;
  }).join('');
  box.innerHTML = `<div class="days-plot" style="--n:${days.length}"><span class="days-max">${max}</span>${cols}</div><div class="tip" hidden></div>`;

  const tip = box.querySelector('.tip'), plot = box.querySelector('.days-plot');
  const show = el => {
    const d = days[Number(el.dataset.i)];
    tip.innerHTML = `<div class="tip-date">${esc(dayLabel(d.at))} · ${d.total} ${d.total === 1 ? 'partida' : 'partidas'} · ${d.wins}V ${d.total - d.wins}D</div>` +
      (d.per.filter(c => c.games).map(c => `<div class="tip-row"><span class="dot" style="--c:${c.p.color}"></span><span>${esc(c.p.name)}</span><span>${c.games} (${c.wins}V)</span></div>`).join('') || '<div class="muted">Nadie jugó</div>');
    tip.hidden = false;
    const r = box.getBoundingClientRect(), e = el.getBoundingClientRect(), tw = tip.offsetWidth;
    const x = e.left - r.left + e.width / 2;
    tip.style.left = `${Math.max(0, Math.min(r.width - tw, x - tw / 2))}px`;
  };
  const hide = () => { tip.hidden = true; };
  plot.addEventListener('pointerover', e => { const el = e.target.closest('.day'); if (el) show(el); });
  plot.addEventListener('pointerleave', hide);
  plot.addEventListener('focusin', e => { const el = e.target.closest('.day'); if (el) show(el); });
  plot.addEventListener('focusout', hide);
}

/* ---------- historial ---------- */
function filterBar(rows) {
  const all = rows.flatMap(r => r.entries);
  const players = (store.view?.order || []).filter(p => all.some(e => e.key === String(p.key).toLowerCase()));
  const pool = filters.jugador ? all.filter(e => e.key === filters.jugador) : all;
  const champs = new Map();
  for (const e of pool) champs.set(e.champion, (champs.get(e.champion) || 0) + 1);
  if (filters.campeon && !champs.has(filters.campeon)) champs.set(filters.campeon, 0);
  const champOpts = [...champs.entries()].sort((a, b) => champName(a[0]).localeCompare(champName(b[0]), 'es'))
    .map(([c, n]) => `<option value="${esc(c)}"${c === filters.campeon ? ' selected' : ''}>${esc(champName(c))} (${n})</option>`).join('');
  const roleOpts = Object.entries(POS_ES).map(([k, label]) => `<option value="${k}"${filters.rol === k ? ' selected' : ''}>${esc(label)}</option>`).join('')
    + (all.some(e => !e.role) ? `<option value="NONE"${filters.rol === 'NONE' ? ' selected' : ''}>Sin rol</option>` : '');
  const sel = (id, label, all, opts) => `<label class="fl"><span>${label}</span><select id="${id}"><option value="">${all}</option>${opts}</select></label>`;
  const active = Object.keys(filters).length;
  const days = rows.map(r => madridDay(r.end)).sort();
  const minDay = days[0] || '', maxDay = days[days.length - 1] || '';
  const chips = quickRanges().map(([label, a, b]) => {
    const on = (filters.desde || '') === a && (filters.hasta || '') === b;
    return `<button type="button" class="rchip${on ? ' on' : ''}" data-desde="${a}" data-hasta="${b}" aria-pressed="${on}">${label}</button>`;
  }).join('');
  const sortOpts = Object.entries(SORTS).filter(([k]) => k).map(([k, o]) => `<option value="${k}"${filters.orden === k ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
  // On a phone the filters fold into one line until opened (or while some filter is on).
  const open = active || fOpen || !matchMedia('(max-width: 680px)').matches;
  return `<details class="fbox" id="fbox"${open ? ' open' : ''}><summary>Filtros, fechas y orden${active ? ` <span class="fcount">${active}</span>` : ''}</summary>
  <div class="range" role="group" aria-label="Rango de fechas">
    <div class="chips">${chips}</div>
    <label class="fl fl-date"><span>Desde</span><input type="date" id="f-desde" value="${esc(filters.desde || '')}" min="${minDay}" max="${maxDay}"></label>
    <label class="fl fl-date"><span>Hasta</span><input type="date" id="f-hasta" value="${esc(filters.hasta || '')}" min="${minDay}" max="${maxDay}"></label>
    <label class="fl"><span>Ordenar</span><select id="f-orden"><option value="">${SORTS[''].label}</option>${sortOpts}</select></label>
  </div>
  <div class="filters" role="search" aria-label="Filtrar partidas">
    ${sel('f-jugador', 'Jugador', 'Todos', players.map(p => `<option value="${esc(String(p.key).toLowerCase())}"${filters.jugador === String(p.key).toLowerCase() ? ' selected' : ''}>${esc(p.name)}</option>`).join(''))}
    ${sel('f-campeon', 'Campeón', 'Todos', champOpts)}
    ${sel('f-rol', 'Rol', 'Todos', roleOpts)}
    ${sel('f-resultado', 'Resultado', 'Todos', Object.entries(RESULTS).map(([k, l]) => `<option value="${k}"${filters.resultado === k ? ' selected' : ''}>${l}</option>`).join(''))}
    ${active ? '<button type="button" class="link" id="f-clear">Quitar filtros</button>' : ''}
  </div></details>`;
}

function entryHtml(row, e, dim) {
  const p = playerByKey(e.key);
  const res = resultOf(e);
  const resTxt = { victoria: 'Victoria', derrota: 'Derrota', remake: 'Remake' }[res];
  const cls = { victoria: 'win', derrota: 'loss', remake: 'remake' }[res];
  const mates = row.entries.filter(x => x !== e).map(x => {
    const q = playerByKey(x.key);
    const txt = `${x.team === e.team ? 'con' : 'contra'} ${esc(q ? q.name : x.key)}`;
    return q ? `<a class="tag" href="${playerHref(q)}">${txt}</a>` : `<span class="tag">${txt}</span>`;
  }).join('');
  const kda = kdaOf(e);
  const mins = row.duration / 60;
  const tag = e.tag ? `<span class="badge ${e.tag === 'MVP' ? 'mvp' : 'ace'}">${esc(e.tag)}</span>` : '';
  const vs = e.vs ? ` <span class="vs">vs ${esc(champName(e.vs))}</span>` : '';
  const flags = [
    e.multi ? `<span class="flag multi m${e.multi}">${MULTI[e.multi]}</span>` : '',
    e.fb ? '<span class="flag">Primera sangre</span>' : '',
    e.solo ? `<span class="flag">${e.solo} solo kill${e.solo === 1 ? '' : 's'}</span>` : '',
  ].join('');
  // the six item slots as the in-game inventory (three by two), empty slots included
  const slots = [...(e.items || []).slice(0, 6), 0, 0, 0, 0, 0, 0].slice(0, 6);
  const items = `<span class="ment-inv hide-sm" aria-label="Objetos">${(e.items || []).length ? slots.map(id => itemImg(id, 'ico')).join('') : ''}</span>`;
  const team = row.kills ? row.kills[String(e.team)] : null;
  const k1 = n => (n / 1000).toFixed(1).replace('.', ',');
  // the small print: what the three figures on the right do not already say
  const more = [
    e.kp != null ? `<span title="Participación en kills">${Math.round(e.kp * 100)}% KP${team != null ? ` de ${team}` : ''}</span>` : '',
    e.gold ? `<span title="Oro ganado">${k1(e.gold)}k oro</span>` : '',
    e.gd15 != null ? `<span class="${e.gd15 >= 0 ? 'up' : 'down'}" title="Oro contra su rival de línea al minuto 15">${e.gd15 >= 0 ? '+' : '−'}${k1(Math.abs(e.gd15))}k al 15</span>` : '',
    e.vision != null ? `<span title="Puntuación de visión">${e.vision} visión</span>` : '',
    e.pings != null ? `<span title="Pings que hizo en la partida; «?» = enemigo desaparecido">📣 ${e.pings} pings${e.q ? ` · ${e.q} «?»` : ''}</span>` : '',
  ].filter(Boolean).join('');
  const extra = more ? `<span class="ment-more">${more}</span>` : '';
  const dmg = e.damage != null
    ? `<div class="ment-fig hide-sm" title="Daño a campeones${e.share != null ? ` (${Math.round(e.share * 100)}% de su equipo)` : ''}"><b>${k1(e.damage)}k</b><small>daño${e.share != null ? ` · ${Math.round(e.share * 100)}%` : ''}</small></div>`
    : '<div class="ment-fig hide-sm"><b class="muted">—</b><small>daño</small></div>';
  const score = e.score != null ? `<a class="score score-link" href="#/nota" title="Nota de la partida (0-10): cómo se calcula">${dec(e.score)}</a>` : '<span class="score muted">—</span>';
  return `<div class="ment ${cls}${dim ? ' dim' : ''}">
    <span class="ment-res" title="${resTxt}"><b aria-hidden="true">${resTxt[0]}</b><span class="sr-only">${resTxt}</span></span>
    ${champImg(e.champion, 'champ')}
    <div class="game-main">
      <span class="game-line">${p ? playerLink(p, null, 'strong') : `<b>${esc(e.key)}</b>`} <span class="ment-champ">${champLink(e.champion, e.key)}</span>${mates}</span>
      <span class="game-sub">${roleLink(e.role, e.key)}${vs}${flags}</span>
      ${extra}
    </div>
    ${items}
    <div class="ment-fig"><b>${e.k}/${e.d}/${e.a}</b><small>${dec(kda)} KDA</small></div>
    ${dmg}
    <div class="ment-fig hide-sm"><b>${e.cs}</b><small>CS · ${mins ? dec(e.cs / mins) : '0'}/min</small></div>
    <div class="ment-score">${score}${tag}</div>
  </div>`;
}

// byDay: the list runs under day strips, so a row does not repeat its date.
function rowHtml(row, active, byDay = false) {
  const ents = row.entries.map(e => entryHtml(row, e, active && !entryMatches(e, filters))).join('');
  const mins = Math.floor(row.duration / 60), secs = String(row.duration % 60).padStart(2, '0');
  const kills = row.kills ? `<span class="mrow-kills" title="Kills de cada equipo">${row.kills['100'] ?? 0}–${row.kills['200'] ?? 0} kills</span>` : '';
  return `<li class="mrow linked">
    <a class="cover" href="${esc(matchHref(row.id))}" aria-label="Ver partida del ${esc(`${fmtDay.format(row.end)}, ${fmtHour.format(row.end)}`)}"></a>
    <div class="mrow-when"><span class="mrow-hour">${esc(fmtHour.format(row.end))}</span>${byDay ? '' : `<span class="mrow-day">${esc(fmtDay.format(row.end))}</span>`}<span class="mrow-dur" title="Duración">${mins}:${secs} min</span>${kills}<span class="mrow-ago">${esc(ago(row.end))}</span></div>
    <div class="mrow-ents">${ents}</div>
  </li>`;
}

// Rows with a header per Spanish day (only in date order): «Hoy · 12 partidas · 8V 4D».
const fmtDayLong = new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ });
function listHtml(rows, all, active, byDay) {
  if (!byDay) return rows.map(r => rowHtml(r, active)).join('');
  const today = madridDay(Date.now());
  const yesterday = madridDay(Date.now() - 864e5);
  const stats = new Map();
  for (const r of all) {
    const d = madridDay(r.end);
    const x = stats.get(d) || { n: 0, w: 0, l: 0 };
    x.n++;
    for (const e of r.entries) if (!e.remake && (!active || entryMatches(e, filters))) { if (e.win) x.w++; else x.l++; }
    stats.set(d, x);
  }
  let prev = '';
  return rows.map(r => {
    const d = madridDay(r.end);
    let head = '';
    if (d !== prev) {
      prev = d;
      const x = stats.get(d);
      const label = d === today ? 'Hoy' : d === yesterday ? 'Ayer' : fmtDayLong.format(r.end);
      head = `<li class="mday"><b>${esc(label)}</b><span>${x.n} ${x.n === 1 ? 'partida' : 'partidas'} · <span class="up">${x.w}V</span> <span class="down">${x.l}D</span></span></li>`;
    }
    return head + rowHtml(r, active, true);
  }).join('');
}

function render(root, data) {
  const sec = root.querySelector('#ml-list');
  if (!sec) return;
  const rows = entriesOf(data.rows || [], DEMO ? store.demoShift : 0).sort((a, b) => b.end - a.end);
  if (filters.campeon) {
    // a hand-typed link may use any capitalisation (campeon=leesin)
    const want = filters.campeon.toLowerCase();
    const hit = rows.flatMap(r => r.entries).find(e => String(e.champion).toLowerCase() === want);
    if (hit) filters.campeon = hit.champion;
  }
  const active = entryActive(filters);
  const ranged = rows.filter(r => inRange(r, filters));
  let list = active ? ranged.filter(r => r.entries.some(e => entryMatches(e, filters))) : ranged;
  const sort = SORTS[filters.orden || ''];
  if (filters.orden === 'antiguas') list = [...list].reverse();
  else if (sort?.row) list = [...list].sort((a, b) => sort.row(b) - sort.row(a));
  else if (sort?.v) {
    const best = r => Math.max(...r.entries.filter(e => !e.remake && (!active || entryMatches(e, filters))).map(sort.v), -1e12);
    list = [...list].sort((a, b) => best(b) - best(a) || b.end - a.end);
  }
  const hits = list.flatMap(r => r.entries).filter(e => !active || entryMatches(e, filters));
  const played = hits.filter(e => !e.remake);
  const wins = played.filter(e => e.win).length;
  const losses = played.length - wins;
  const sum = f => played.reduce((s, e) => s + (f(e) || 0), 0);
  const scored = played.filter(e => e.score != null);
  const summary = `${list.length} ${list.length === 1 ? 'partida' : 'partidas'}${played.length ? ` · ${wins}V ${losses}D (${Math.round(wins / played.length * 100)}%)` : ''}`
    + (played.length ? ` · KDA ${dec((sum(e => e.k) + sum(e => e.a)) / Math.max(1, sum(e => e.d)))}` : '')
    + (scored.length ? ` · nota media ${dec(scored.reduce((s, e) => s + e.score, 0) / scored.length)}` : '');
  const body = !rows.length ? '<p class="empty">Aún no hay partidas del reto guardadas.</p>'
    : !list.length ? '<p class="empty">Ninguna partida cumple estos filtros. <button type="button" class="link" id="f-clear2">Quitar filtros</button></p>'
      : `<ol class="mlist">${listHtml(list.slice(0, shown), list, active, !filters.orden || filters.orden === 'antiguas')}</ol>
        ${list.length > shown ? `<p class="more"><button type="button" class="btn-link" id="m-more">Ver ${Math.min(PAGE, list.length - shown)} más</button>
          <button type="button" class="btn-link ghost" id="m-all">Ver las ${list.length}</button></p>` : ''}`;
  sec.innerHTML = `<div class="block-head"><h2 id="ml-h">Partidas</h2><p class="hint" id="ml-sum" aria-live="polite">${summary}</p></div>
    ${filterBar(rows)}
    ${body}`;
  wire(root, data);
  if (!performance.getEntriesByName('partidas-rendered').length) performance.mark('partidas-rendered');
}

function wire(root, data) {
  const set = (k, v) => {
    if (v) filters[k] = v; else delete filters[k];
    if (k === 'jugador' && filters.campeon) {
      // keep the champion only if that player has played it
      const rows = entriesOf(data.rows || []);
      if (v && !rows.some(r => r.entries.some(e => e.key === v && e.champion === filters.campeon))) delete filters.campeon;
    }
    shown = PAGE;
    writeFilters();
    render(root, data);
    root.querySelector(`#f-${k}`)?.focus();
  };
  for (const k of [...ENTRY_KEYS, 'desde', 'hasta', 'orden']) {
    root.querySelector(`#f-${k}`)?.addEventListener('change', e => set(k, e.target.value));
  }
  root.querySelector('#fbox')?.addEventListener('toggle', e => { fOpen = e.target.open; });
  root.querySelectorAll('.range .rchip').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.desde) filters.desde = b.dataset.desde; else delete filters.desde;
    if (b.dataset.hasta) filters.hasta = b.dataset.hasta; else delete filters.hasta;
    shown = PAGE;
    writeFilters();
    render(root, data);
    root.querySelector('.range .rchip.on')?.focus();
  }));
  root.querySelector('#m-all')?.addEventListener('click', () => {
    shown = Infinity;
    saveShown();
    render(root, data);
  });
  const clear = () => { filters = {}; shown = PAGE; writeFilters(); render(root, data); };
  root.querySelector('#f-clear')?.addEventListener('click', clear);
  root.querySelector('#f-clear2')?.addEventListener('click', clear);
  root.querySelector('#m-more')?.addEventListener('click', () => {
    const first = shown;
    shown += PAGE;
    saveShown();
    render(root, data);
    root.querySelectorAll('.mlist > li.mrow')[first]?.querySelector('a')?.focus({ preventScroll: true });
  });
}

const SHELL = `<section class="block live-block" aria-label="Jugando ahora"><div id="ml-live"></div></section>
  <section class="block" id="ml-list" aria-labelledby="ml-h"><div class="block-head"><h2 id="ml-h">Partidas</h2></div>${loadingHtml('Cargando partidas…', 5)}</section>
  <section class="block" aria-labelledby="days-h" id="days-block" hidden>
    <div class="block-head"><h2 id="days-h">Partidas por día</h2><div id="days-legend" class="legend"></div></div>
    <div id="days" class="days"></div>
  </section>`;

function update(root) {
  if (!root.querySelector('#ml-list')) { root.innerHTML = SHELL; lastKey = ''; liveHtml = ''; daysSig = ''; }
  const sec = root.querySelector('#ml-list');
  if (!store.view) {
    if (store.error) sec.innerHTML = '<div class="block-head"><h2>Partidas</h2></div><p class="empty">No se pudieron cargar los datos.</p>';
    return;
  }
  renderLive(root);
  renderDays(root);
  loadStats().then(data => {
    // don't repaint if the user already left the page
    if (root.dataset.route !== 'partidas') return;
    // First paint once champion and item names are in, or DD_WAIT_MS after opening the page if Data
    // Dragon is slow or hangs: painting before and again after cut the entry choreography short and
    // showed internal names, but a hung request must not leave the page loading for ever.
    if (!ddReady && !ddWaited && store.ddVersion) return;
    // Repaint only when something visible changed (new games, champion and item names, player list),
    // so the minute-by-minute refresh doesn't close an open dropdown or drop keyboard focus.
    const key = `${data.rows?.length}|${data.rows?.[0]?.id}|${store.ddVersion}|${ddReady}|${champName('LeeSin')}|${store.view.players.length}`;
    if (key === lastKey) return;
    const scrolled = window.scrollY;
    const again = lastKey !== '';
    lastKey = key;
    render(root, data);
    if (again) window.scrollTo(0, scrolled);
  }).catch(e => {
    if (root.dataset.route !== 'partidas') return;
    const text = e.code === NO_MATCH_DATA ? esc(e.message)
      : `No se pudo leer el historial (data/${esc(matchData('stats'))}.json: ${esc(e.message)}).`;
    sec.innerHTML = `<div class="block-head"><h2>Partidas</h2></div><p class="empty">${text}</p>`;
  });
}

// Champion and item names (tooltips) come from Data Dragon, at the version state.json fixes
// (asked before state.json arrives, Data Dragon would settle on its newest version instead).
let ddReady = false;
let ddWaited = false; // DD_WAIT_MS have passed since this visit opened: paint without the names
let ddTimer = 0;
export const DD_WAIT_MS = 1500;

export const matchesPage = {
  title: 'Partidas',
  mount(root, params) {
    filters = readFilters(params.query);
    // coming back to this list (browser «atrás», or a reload) keeps the «Ver más» already opened,
    // so the remembered scroll position still exists: it is saved in this history entry
    shown = Math.max(PAGE, Number(history.state?.shown) || PAGE);
    root.innerHTML = SHELL;
    lastKey = ''; liveHtml = ''; daysSig = '';
    ddWaited = false;
    clearTimeout(ddTimer);
    if (!ddReady) ddTimer = setTimeout(() => { ddWaited = true; if (root.dataset.route === 'partidas') update(root); }, DD_WAIT_MS);
    update(root);
    if (!ddReady) stateReady().then(() => loadSets('champion', 'item')).then(() => { ddReady = true; if (root.dataset.route === 'partidas') update(root); });
  },
  update,
};
