// Player page (#/jugador/<clave>): everything stats.json knows about one player, next to the
// group average. Header and form come from state.json (store.view); the rest from stats.json
// (players[key]: global, champions, roles, map, trends; rows for the score chart and last games).
import {
  esc, store, DEMO, POS_ES, avatar, champImg, champName, rankName, tierClass, matchHref,
  fmtInt, fmtDur, ago, NO_MATCH_DATA, champHref, roleHref, champLink, roleLink, loadingHtml,
} from './shared.js';
import { rosterHtml, playerCard, paint } from './home.js';
import { TZ } from './stats.js';
import { loadStats } from './matches.js';
import { lineChart } from './charts.js';
import { minimapSvg } from './minimap.js';
import { keepUi } from './keep.js';
import { assignLabels, duelOf, labelPlayers, labelRanking, LABELS, RECORDS, recordsOf, tablistHtml, showPanel, tabKey } from './compare.js';

/* ---------- format ---------- */
const dec = (x, n = 1) => (x == null ? '—' : Number(x).toFixed(n).replace('.', ','));
const pct = x => (x == null ? '—' : `${Math.round(x * 100)}%`);
const int = x => (x == null ? '—' : fmtInt.format(Math.round(x)));
const signed = (x, f = int) => (x == null ? '—' : `${x > 0 ? '+' : x < 0 ? '−' : '±'}${f(Math.abs(x))}`);
const secs = x => (x == null ? '—' : fmtDur(x));
const fmtDay = new Intl.DateTimeFormat('es-ES', { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ });
const fmtShort = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', timeZone: TZ });
export const MIN_TREND = 1; // a bucket with fewer games is not drawn

/* ---------- catalogue (plan §3) ---------- */
// kind: 'avg' compares the value with the group's; 'total' shows the player's total and compares
// per game; 'max' only shows the value. better: 1 higher is better, -1 lower is better, 0 neutral.
const obj = k => s => s.objectives?.[k];
// Pings by kind per game (only over the games stored with pings).
const pk = (...kinds) => s => (s?.pingGames ? kinds.reduce((t, k) => t + (s.pingKinds?.[k] || 0), 0) : null);
export const GROUPS = [
  { id: 'combate', title: 'Combate', items: [
    { k: 'kda', l: 'KDA', f: v => dec(v, 2), better: 1, t: '(kills + asistencias) / muertes' },
    { k: 'kda3', l: 'K / D / A', get: s => (s.kills == null ? null : s.kills), f: (v, s) => `${dec(s.kills)} / ${dec(s.deaths)} / ${dec(s.assists)}`, better: 0, t: 'Media por partida' },
    { k: 'kp', l: 'Participación en kills', f: pct, better: 1, t: 'Kills del equipo en las que participa' },
    { k: 'damageShare', l: 'Cuota de daño', f: pct, better: 1, t: 'Parte del daño a campeones de su equipo' },
    { k: 'dpm', l: 'Daño/min', f: int, better: 1 },
    { k: 'damageTakenShare', l: 'Cuota de daño recibido', f: pct, better: 0, t: 'Parte del daño que recibe su equipo' },
    { k: 'soloKills', l: 'Kills en solitario', kind: 'total', better: 1 },
    { k: 'firstBloods', l: 'Primeras sangres', kind: 'total', better: 1 },
    { k: 'multis', l: 'Dobles · triples · cuádruples · pentas', kind: 'max', get: s => (s.doubles == null ? null : s.doubles), f: (v, s) => `${s.doubles ?? 0} · ${s.triples ?? 0} · ${s.quadras ?? 0} · ${s.pentas ?? 0}`, better: 0 },
    { k: 'largestSpree', l: 'Mayor racha', kind: 'max', f: v => v, better: 0, t: 'Kills seguidas sin morir, su mejor partida' },
    { k: 'cc', l: 'Control aplicado', f: v => `${dec(v)} s`, better: 1, t: 'Segundos de control a rivales por partida' },
    { k: 'healShield', l: 'Curas y escudos a aliados', f: int, better: 1, t: 'Por partida' },
    { k: 'timeDead', l: 'Tiempo muerto', f: secs, better: -1, t: 'Por partida, en minutos:segundos' },
  ] },
  { id: 'linea', title: 'Línea', hint: 'Contra su rival directo de línea, en el minuto 10 y 15.', items: [
    { k: 'goldDiff10', l: 'Oro ±10', f: v => signed(v), better: 1 },
    { k: 'goldDiff15', l: 'Oro ±15', f: v => signed(v), better: 1 },
    { k: 'csDiff10', l: 'CS ±10', f: v => signed(v, x => dec(x)), better: 1 },
    { k: 'csDiff15', l: 'CS ±15', f: v => signed(v, x => dec(x)), better: 1 },
    { k: 'xpDiff10', l: 'Experiencia ±10', f: v => signed(v), better: 1 },
    { k: 'xpDiff15', l: 'Experiencia ±15', f: v => signed(v), better: 1 },
    { k: 'laneAhead15', l: 'Por delante al 15', f: pct, better: 1, t: 'Partidas en las que iba por delante en oro de su rival al minuto 15' },
    { k: 'csAt10', l: 'CS al minuto 10', f: v => dec(v), better: 1 },
    { k: 'maxCsLead', l: 'Máxima ventaja de CS', f: v => dec(v), better: 1 },
    { k: 'plates', l: 'Placas de torre', f: v => dec(v), better: 1, t: 'Por partida' },
    { k: 'deathsBefore10', l: 'Muertes antes del 10', f: v => dec(v, 2), better: -1, t: 'Por partida' },
  ] },
  { id: 'economia', title: 'Economía', items: [
    { k: 'gpm', l: 'Oro/min', f: int, better: 1 },
    { k: 'cspm', l: 'CS/min', f: v => dec(v), better: 1 },
    { k: 'goldSpent', l: 'Oro gastado', f: int, better: 1, t: 'Por partida' },
  ] },
  { id: 'vision', title: 'Visión', hint: 'Riot no da dónde se ponen los wards, solo cuántos.', items: [
    { k: 'vpm', l: 'Visión/min', f: v => dec(v, 2), better: 1 },
    { k: 'wardsPlaced', l: 'Wards puestos', f: v => dec(v), better: 1, t: 'Por partida' },
    { k: 'wardsKilled', l: 'Wards destruidos', f: v => dec(v), better: 1, t: 'Por partida' },
    { k: 'controlWards', l: 'Wards de control', f: v => dec(v), better: 1, t: 'Comprados por partida' },
  ] },
  { id: 'objetivos', title: 'Objetivos', hint: 'Porcentaje de los de su equipo en los que participa.', items: [
    { k: 'objectiveShare', l: 'Objetivos épicos', f: pct, better: 1, t: 'Dragones, barones, heraldos, larvas y Atakhan' },
    { k: 'dragon', l: 'Dragones', get: obj('dragon'), f: pct, better: 1 },
    { k: 'baron', l: 'Barones', get: obj('baron'), f: pct, better: 1 },
    { k: 'herald', l: 'Heraldos', get: obj('herald'), f: pct, better: 1 },
    { k: 'grubs', l: 'Larvas', get: obj('grubs'), f: pct, better: 1 },
    { k: 'towers', l: 'Torres', f: v => dec(v), better: 1, t: 'Torres en las que participa, por partida' },
    { k: 'buildingDamage', l: 'Daño a torres', f: int, better: 1, t: 'Por partida' },
    { k: 'objectiveDamage', l: 'Daño a objetivos', f: int, better: 1, t: 'Por partida' },
  ] },
  { id: 'pings', title: 'Pings', hint: 'Por partida, solo de las partidas guardadas con pings. Riot no da el chat.', items: [
    { k: 'pings', l: 'Pings', get: s => (s?.pingGames ? s.pings : null), f: v => dec(v), better: 0, t: 'Todos los pings por partida' },
    { k: 'q', l: '«?» a su equipo', get: pk('enemyMissingPings'), f: v => dec(v), better: -1, t: 'Enemigo desaparecido' },
    { k: 'help', l: 'Pide ayuda', get: pk('assistMePings'), f: v => dec(v), better: 0 },
    { k: 'back', l: 'Retirada', get: pk('retreatPings', 'getBackPings'), f: v => dec(v), better: 0, t: 'Retirada y «vuelve atrás»' },
    { k: 'danger', l: 'Peligro', get: pk('dangerPings'), f: v => dec(v), better: 0 },
    { k: 'allin', l: 'All in', get: pk('allInPings'), f: v => dec(v), better: 0 },
    { k: 'omw', l: 'En camino', get: pk('onMyWayPings'), f: v => dec(v), better: 0 },
    { k: 'command', l: 'Mando', get: pk('commandPings'), f: v => dec(v), better: 0 },
    { k: 'visionp', l: 'De visión', get: pk('enemyVisionPings', 'needVisionPings', 'visionClearedPings'), f: v => dec(v), better: 0, t: 'Ward enemigo, falta visión y zona limpia' },
    { k: 'pingGames', l: 'Partidas con pings', get: s => s?.pingGames || null, f: v => String(v), better: 0, kind: 'max' },
  ] },
  { id: 'mecanica', title: 'Mecánica', hint: 'Lo que mide Riot de las habilidades.', items: [
    { k: 'skillshotsHit', l: 'Habilidades acertadas', f: v => dec(v), better: 1, t: 'Por partida' },
    { k: 'skillshotsDodged', l: 'Habilidades esquivadas', f: v => dec(v), better: 1, t: 'Por partida' },
  ] },
];

const valueOf = (it, s) => (it.get ? it.get(s) : s?.[it.k]);

// Pure: one catalogue item for a player (s) against the group (g). Returns the text to show,
// the comparison text and its direction ('up' better than the group, 'down' worse, '' neutral).
export function statCell(it, s, g) {
  const v = valueOf(it, s);
  const fmt = it.f || int;
  if (v == null) return { value: '—', cmp: '', dir: '' };
  if (it.kind === 'max') return { value: String(fmt(v, s)), cmp: '', dir: '' };
  let mine = v, theirs = g ? valueOf(it, g) : null, value = fmt(v, s), cmpFmt = x => fmt(x, g);
  if (it.kind === 'total') {
    value = int(v);
    mine = s.games ? v / s.games : null;
    theirs = theirs != null && g?.games ? theirs / g.games : null;
    cmpFmt = x => `${dec(x, 2)}/partida`;
  }
  if (theirs == null || mine == null) return { value, cmp: '', dir: '' };
  const diff = (mine - theirs) * (it.better || 0);
  const tol = Math.max(1e-9, Math.abs(theirs) * 0.005);
  const dir = !it.better || Math.abs(mine - theirs) <= tol ? '' : diff > 0 ? 'up' : 'down';
  const own = it.kind === 'total' ? `${dec(mine, 2)}/partida · ` : '';
  return { value: String(value), cmp: `${own}grupo ${cmpFmt(theirs)}`, dir };
}

/* ---------- trends ---------- */
const HOUR_BANDS = [
  { l: 'Madrugada (0-6 h)', from: 0, to: 6 }, { l: 'Mañana (6-14 h)', from: 6, to: 14 },
  { l: 'Tarde (14-20 h)', from: 14, to: 20 }, { l: 'Noche (20-24 h)', from: 20, to: 24 },
];
const WEEKDAYS = { 1: 'Lunes', 2: 'Martes', 3: 'Miércoles', 4: 'Jueves', 5: 'Viernes', 6: 'Sábado', 7: 'Domingo' };
const DURATIONS = { '<25': 'Menos de 25 min', '25-30': '25-30 min', '30-35': '30-35 min', '35+': '35 min o más' };

// Pure: byHour {hour: [games, wins]} -> the four bands of the day.
export function hourBands(byHour = {}) {
  return HOUR_BANDS.map(b => {
    const gw = [0, 0];
    for (const [h, [n, w]] of Object.entries(byHour)) if (+h >= b.from && +h < b.to) { gw[0] += n; gw[1] += w; }
    return { l: b.l, gw };
  });
}

// Pure: trends with the ?demo date shift applied to the hour, weekday and day keys (whole hours
// and whole days; the demo data is not shifted on disk, see shiftDemo in shared.js).
export function shiftTrends(t, ms) {
  const h = Math.round(ms / 36e5);
  if (!t || !h) return t;
  const days = Math.round(h / 24);
  const remap = (obj, fn) => {
    const out = {};
    for (const [k, [n, w]] of Object.entries(obj || {})) {
      const c = out[fn(k)] || (out[fn(k)] = [0, 0]);
      c[0] += n; c[1] += w;
    }
    return out;
  };
  const day = k => { const x = new Date(`${k}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + days); return x.toISOString().slice(0, 10); };
  return {
    ...t,
    byHour: remap(t.byHour, k => String((((+k + h) % 24) + 24) % 24)),
    byWeekday: remap(t.byWeekday, k => String(((((+k - 1 + days) % 7) + 7) % 7) + 1)),
    byDay: Object.fromEntries(Object.entries(remap(t.byDay, day)).sort()),
  };
}

// Pure: every trend card of a player (t) with the group's (gt) bucket for comparison.
export function trendCards(t, gt) {
  const gh = hourBands(gt?.byHour);
  return [
    { id: 'hora', title: 'Por hora del día', hint: 'Hora de España a la que empezó la partida.', rows: hourBands(t.byHour).map((r, i) => ({ ...r, g: gh[i].gw })) },
    { id: 'semana', title: 'Por día de la semana', rows: Object.entries(t.byWeekday || {}).map(([k, gw]) => ({ l: WEEKDAYS[k] || k, gw, g: gt?.byWeekday?.[k] })) },
    { id: 'dia', title: 'Por día', rows: Object.entries(t.byDay || {}).map(([k, gw]) => ({ l: fmtDay.format(Date.parse(`${k}T12:00:00Z`)), gw, g: gt?.byDay?.[k] })) },
    { id: 'tilt', title: 'Después de la anterior', hint: 'La siguiente partida de la misma sesión.', rows: [
      { l: 'Tras una derrota', gw: t.afterLoss, g: gt?.afterLoss }, { l: 'Tras una victoria', gw: t.afterWin, g: gt?.afterWin }] },
    { id: 'lado', title: 'Por lado', rows: [
      { l: 'Lado azul', gw: t.bySide?.blue, g: gt?.bySide?.blue }, { l: 'Lado rojo', gw: t.bySide?.red, g: gt?.bySide?.red }] },
    { id: 'duracion', title: 'Por duración', rows: Object.entries(t.byDuration || {}).map(([k, gw]) => ({ l: DURATIONS[k] || k, gw, g: gt?.byDuration?.[k] })) },
    { id: 'al15', title: 'Su equipo al minuto 15', hint: 'Por delante o por detrás = 1.000 de oro de diferencia o más.', rows: [
      { l: 'Por delante', gw: t.ahead15, g: gt?.ahead15 }, { l: 'Igualado', gw: t.even15, g: gt?.even15 }, { l: 'Por detrás', gw: t.behind15, g: gt?.behind15 }] },
  ].map(c => ({ ...c, rows: c.rows.filter(r => r.gw && r.gw[0] >= MIN_TREND) })).filter(c => c.rows.length);
}

function trendRow(r, color) {
  const [n, w] = r.gw;
  const wr = w / n;
  const g = r.g && r.g[0] ? r.g[1] / r.g[0] : null;
  const label = `${r.l}: ${Math.round(wr * 100)}% de victorias en ${n} ${n === 1 ? 'partida' : 'partidas'}${g != null ? `; grupo ${Math.round(g * 100)}%` : ''}`;
  return `<div class="tr-row" title="${esc(label)}"><span class="tr-l">${esc(r.l)}</span>
    <span class="tr-bar" role="img" aria-label="${esc(label)}"><span style="width:${(wr * 100).toFixed(1)}%;--c:${color}"></span>${g != null ? `<i style="left:${(g * 100).toFixed(1)}%"></i>` : ''}</span>
    <b>${Math.round(wr * 100)}%</b><small>${w}V ${n - w}D</small></div>`;
}

/* ---------- page state ---------- */
const st = { key: null, panel: 'perfil', drawn: null, stats: null, error: null, layer: 'deaths', sort: { champions: ['games', -1], roles: ['games', -1] }, chart: null, scoreArgs: null, shown: 10 };
const GAMES_PAGE = 10;

// The page under the header: one tab at a time (the one shown goes in the link, ?seccion=<id>).
export const PL_SECTIONS = [
  { id: 'perfil', l: 'Perfil y beef' },
  { id: 'estadisticas', l: 'Estadísticas' },
  { id: 'campeones', l: 'Campeones y roles' },
  { id: 'mapa', l: 'Mapa' },
  { id: 'tendencias', l: 'Tendencias' },
  { id: 'partidas', l: 'Nota y partidas' },
];
const plSection = q => { const id = q?.get('seccion'); return PL_SECTIONS.some(x => x.id === id) ? id : 'perfil'; };

function shell(p) {
  const key = encodeURIComponent(String(p.key || '').toLowerCase());
  const panel = (id, html) => `<div class="cmp-panel pl-panel" role="tabpanel" id="pl-p-${id}" aria-labelledby="pl-t-${id}"${id === st.panel ? '' : ' hidden'}>${html}</div>`;
  return `<section class="block pl-head" aria-labelledby="player-h">
      <nav class="pl-nav" aria-label="Fichas de los jugadores"><a class="mh-back" href="#/">Volver a la portada</a><div id="pl-roster"></div></nav>
      <div id="pl-top"></div>
      <div id="pl-wait">${loadingHtml('Cargando estadísticas…', 4)}</div>
    </section>
    <section class="block pl-body" id="pl-body" aria-label="${esc(`Ficha de ${p.name}`)}" hidden>
      ${tablistHtml('pl', `Secciones de la ficha de ${p.name}`, PL_SECTIONS, st.panel)}
      ${panel('perfil', `<p class="hint cmp-lead">Sus etiquetas frente al grupo y cómo queda contra cada uno de los otros, estadística a estadística.</p>
        <div id="pl-beef"></div>`)}
      ${panel('estadisticas', `<p class="hint cmp-lead">Media por partida en el reto, sin remakes. Debajo, la del grupo: <span class="up">▲</span> mejor que el grupo, <span class="down">▼</span> peor.</p>
        <div id="pl-stats" class="pl-groups"></div>`)}
      ${panel('campeones', `<div class="pl-part-head"><h3 class="cmp-sub">Por campeón</h3><p class="hint">Toca una columna para ordenar.</p></div>
        <div id="pl-champs"></div>
        <div class="pl-part-head"><h3 class="cmp-sub">Por rol</h3></div>
        <div id="pl-roles"></div>`)}
      ${panel('mapa', `<p class="hint cmp-lead">Dónde mata y dónde muere: todas sus partidas del reto con línea de tiempo, en casillas de la Grieta. Cuanto más intensa, más veces.</p>
        <div id="pl-map"></div>`)}
      ${panel('tendencias', `<p class="hint cmp-lead">Porcentaje de victorias. La marca fina de cada barra es el del grupo en lo mismo.</p>
        <div id="pl-trends"></div>`)}
      ${panel('partidas', `<div class="pl-part-head"><h3 class="cmp-sub">Nota de partida</h3><a class="award-link" href="#/nota">Cómo se calcula la nota</a></div>
        <div id="pl-score"></div>
        <div class="pl-part-head"><h3 class="cmp-sub">Sus partidas</h3>
          <a class="award-link" href="#/partidas?jugador=${key}">Con filtros, fechas y orden en el historial</a>
          <a class="award-link" href="#/clips?jugador=${key}">Sus clips</a></div>
        <ol id="pl-games" class="recent"></ol><p class="more" id="pl-more"></p>`)}
    </section>`;
}

function setPanel(root, id) {
  if (!PL_SECTIONS.some(x => x.id === id)) return;
  st.panel = id;
  history.replaceState(history.state, '', `${location.hash.split('?')[0]}${id === 'perfil' ? '' : `?seccion=${id}`}`);
  rosterPanel(root);
  showPanel(root, 'pl', id);
  // the score chart draws once its box has a width
  if (id === 'partidas' && st.scoreArgs) renderScore(...st.scoreArgs);
}

// The other players' links keep the tab on screen: from someone's stats to the next one's.
function rosterPanel(root) {
  root.querySelectorAll('#pl-roster a[href^="#/jugador/"]').forEach(a => {
    const href = a.getAttribute('href').split('?')[0];
    a.setAttribute('href', st.panel === 'perfil' ? href : `${href}?seccion=${st.panel}`);
  });
}

/* ---------- header ---------- */
function topHtml(p, s, shift) {
  const r = p.rank;
  const g = s?.global;
  // Games, winrate and KDA always from state.json, which has every game of the challenge; the
  // rest from stats.json, which only counts the games whose full file is already downloaded.
  const tiles = [
    ['Partidas', p.games.length, p.games.length ? `${p.wins}V ${p.losses}D` : ''],
    ['Winrate', p.wr != null ? pct(p.wr) : '—', ''],
    ['KDA', p.kda != null ? dec(p.kda, 2) : '—', p.avg ? `${dec(p.avg.k)} / ${dec(p.avg.d)} / ${dec(p.avg.a)}` : ''],
    ['Nota media', g?.score != null ? dec(g.score) : '—', '<a href="#/nota">Cómo se calcula</a>'],
    ['MVP · ACE', g ? `${g.mvp} · ${g.ace}` : '—', 'veces'],
    ['Por delante al 15', g?.laneAhead15 != null ? pct(g.laneAhead15) : '—', 'contra su rival'],
  ];
  const all = p.games;
  const form = all.map(x => `<a class="${x.win ? 'w' : 'l'}" href="${esc(matchHref(x.id))}" title="${esc(champName(x.champion))} · ${x.kills}/${x.deaths}/${x.assists}">${x.win ? 'V' : 'D'}</a>`).join('');
  const lp = p.rates ? `<p class="pcard-lp">LP por partida: <b class="up">+${p.rates.gain}</b> / <b class="down">−${p.rates.loss}</b>${p.base ? ` · ${esc(p.baseLabel)}: <b>${p.deltaEst ? '≈ ' : ''}${esc(rankName(p.base.rank))}</b>` : ''}${p.delta != null ? ` · <b class="${p.delta > 0 ? 'up' : p.delta < 0 ? 'down' : ''}">${p.deltaEst ? '≈' : ''}${p.delta > 0 ? '+' : p.delta < 0 ? '−' : '±'}${Math.abs(p.delta)} LP</b> desde el inicio` : ''}</p>` : '';
  return `<div class="pl-id" style="--c:${p.color}">${avatar(p, 'xl')}<div class="pl-id-main">
      <h2 id="player-h" class="pl-title">${esc(p.name)}</h2>
      <p class="pl-sub">${esc(p.riotId || '')}${p.pos ? ` · ${p.pos}.º en la clasificación` : ''}</p>
      <div class="pcard-rank">${r ? `<span class="tier-badge ${tierClass(r.tier)}">${esc(rankName(r))}</span><span>${r.lp} LP</span>` : '<span>Sin clasificar</span>'}${r ? `<span>Temporada: ${r.wins}V ${r.losses}D</span>` : ''}</div>
    </div></div>
    <div class="stats pl-tiles" style="--c:${p.color}">${tiles.map(([k, v, sub]) => `<div class="stat"><span>${k}</span><b>${esc(v)}</b>${sub ? `<small>${sub}</small>` : ''}</div>`).join('')}</div>
    ${coverageNote(p, g)}
    ${lp}
    ${form ? `<div><p class="sub-h">Todas sus partidas del reto (${all.length}, la más reciente a la derecha)</p><div class="form form-all">${form}</div></div>` : ''}`;
}

// Pure: notice when the detailed stats (stats.json) cover fewer games than the challenge has.
export function coverageNote(p, g) {
  const total = p.games.length, have = g?.games ?? 0;
  if (!g || have >= total) return '';
  return `<p class="hint note">Las estadísticas detalladas (nota, línea, campeones, mapa…) van por ${have} de sus ${total} partidas: las que faltan se descargan solas en las próximas actualizaciones.</p>`;
}

/* ---------- stats groups ---------- */
function groupsHtml(s, g) {
  return GROUPS.map(gr => `<section class="pl-group" aria-labelledby="plg-${gr.id}">
      <h3 id="plg-${gr.id}">${esc(gr.title)}</h3>${gr.hint ? `<p class="hint">${esc(gr.hint)}</p>` : ''}
      <dl class="pl-dl">${gr.items.map(it => {
        const c = statCell(it, s, g);
        return `<div class="pl-dt"${it.t ? ` title="${esc(it.t)}"` : ''}><dt>${esc(it.l)}</dt><dd><b>${esc(c.value)}</b>${c.cmp ? `<small>${c.dir ? `<i class="${c.dir}" aria-label="${c.dir === 'up' ? 'mejor que el grupo' : 'peor que el grupo'}">${c.dir === 'up' ? '▲' : '▼'}</i> ` : ''}${esc(c.cmp)}</small>` : ''}</dd></div>`;
      }).join('')}</dl></section>`).join('');
}

/* ---------- champion and role tables ---------- */
const TCOLS = [
  { k: 'games', l: 'Partidas', f: v => v },
  { k: 'wr', l: 'Winrate', f: pct, sub: r => `${r.wins}V ${r.losses}D` },
  { k: 'kda', l: 'KDA', f: v => dec(v, 2) },
  { k: 'score', l: 'Nota', f: v => dec(v) },
  { k: 'kp', l: 'KP', f: pct, hide: true, t: 'Participación en kills' },
  { k: 'dpm', l: 'Daño/min', f: int, hide: true },
  { k: 'goldDiff15', l: 'Oro ±15', f: v => signed(v), hide: true, diff: true },
  { k: 'cspm', l: 'CS/min', f: v => dec(v), hide: true },
];

// Pure: sorted rows of a table ({ name, ...stats }) by column k, dir 1 asc / -1 desc; nulls last.
export function sortRows(rows, k, dir) {
  return [...rows].sort((a, b) => {
    const x = k === 'name' ? a.label : a[k], y = k === 'name' ? b.label : b[k];
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    if (k === 'name') return dir * String(x).localeCompare(String(y), 'es');
    return dir * (x - y) || b.games - a.games;
  });
}

function tableHtml(id, rows, firstLabel, icon, link) {
  const [k, dir] = st.sort[id];
  const th = (key, label, cls = '', t = '') => {
    const on = k === key;
    return `<th class="${cls}"${on ? ` aria-sort="${dir > 0 ? 'ascending' : 'descending'}"` : ''}><button type="button" class="th-sort${on ? ' on' : ''}" data-table="${id}" data-k="${key}"${t ? ` title="${esc(t)}"` : ''}>${esc(label)}${on ? `<i aria-hidden="true">${dir > 0 ? '▲' : '▼'}</i>` : ''}</button></th>`;
  };
  const body = sortRows(rows, k, dir).map(r => `<tr>
      <th scope="row"><a class="st-who clink" href="${esc(link(r))}" title="${esc(`Ver sus partidas: ${r.label}`)}">${icon(r)}<span>${esc(r.label)}</span></a></th>
      ${TCOLS.map(c => {
        const v = r[c.k];
        const cls = (c.hide ? ' hide-sm' : '') + (c.diff && v != null ? (v > 0 ? ' up' : v < 0 ? ' down' : '') : '');
        return `<td class="r${cls}">${v == null ? '—' : esc(c.f(v))}${c.sub ? `<small>${esc(c.sub(r))}</small>` : ''}</td>`;
      }).join('')}
    </tr>`).join('');
  return `<div class="table-scroll"><table class="board pl-table"><thead><tr>${th('name', firstLabel, 'l')}${TCOLS.map(c => th(c.k, c.l, `r${c.hide ? ' hide-sm' : ''}`, c.t)).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function renderTables(s) {
  const champs = Object.entries(s.champions || {}).map(([name, c]) => ({ ...c, label: champName(name), champion: name }));
  const roles = Object.entries(s.roles || {}).map(([role, c]) => ({ ...c, label: POS_ES[role] || 'Sin rol', role }));
  const ch = document.getElementById('pl-champs'), ro = document.getElementById('pl-roles');
  if (ch) paint(ch, champs.length ? tableHtml('champions', champs, 'Campeón', r => champImg(r.champion, 'champ', 28), r => champHref(r.champion, st.key)) : '<p class="empty">Sin partidas todavía.</p>');
  if (ro) paint(ro, roles.length ? tableHtml('roles', roles, 'Rol', r => `<span class="role-ico" aria-hidden="true">${esc((POS_ES[r.role] || '?').slice(0, 1))}</span>`, r => roleHref(POS_ES[r.role] ? r.role : '', st.key)) : '<p class="empty">Sin partidas todavía.</p>');
}

/* ---------- map ---------- */
const LAYERS = {
  deaths: { label: 'Muertes', one: 'muerte', many: 'muertes', color: 'var(--loss)' },
  kills: { label: 'Kills', one: 'kill', many: 'kills', color: 'var(--win)' },
};
function renderMap(s, cell) {
  const box = document.getElementById('pl-map');
  if (!box) return;
  const L = LAYERS[st.layer];
  const cells = s.map?.[st.layer] || [];
  const total = cells.reduce((n, c) => n + c[2], 0);
  const top = [...cells].sort((a, b) => b[2] - a[2])[0];
  paint(box, `<div class="mm-wrap">
      <div class="mm-map" style="--mm:${L.color}">${minimapSvg({ cells, cell, color: L.color, label: `${L.label} de ${s.name} en el minimapa: ${total} en total` })}</div>
      <div class="mm-side">
        <div class="segs" role="group" aria-label="Capa del mapa">${Object.entries(LAYERS).map(([id, x]) => `<button type="button" class="seg${id === st.layer ? ' on' : ''}" data-layer="${id}" aria-pressed="${id === st.layer}">${x.label}</button>`).join('')}</div>
        <p class="mm-total"><b>${fmtInt.format(total)}</b> ${total === 1 ? L.one : L.many}</p>
        ${total ? `<div class="mm-scale"><span>Menos</span><i style="--c:${L.color}"></i><span>Más</span></div>` : ''}
        ${top ? `<p class="hint">La casilla más repetida tiene ${top[2]} ${top[2] === 1 ? L.one : L.many}. Cada casilla mide 500 unidades del mapa (la Grieta mide unas 15.000).</p>` : '<p class="hint">Sin datos de posición todavía: salen de la línea de tiempo de cada partida.</p>'}
        <p class="hint">Azul abajo a la izquierda, rojo arriba a la derecha.</p>
      </div>
    </div>`);
}

/* ---------- trends ---------- */
function renderTrends(s, group, shift, color) {
  const box = document.getElementById('pl-trends');
  if (!box) return;
  const t = s.trends || {};
  const cards = trendCards(shiftTrends(t, shift), shiftTrends(group?.trends, shift));
  const link = id => {
    const e = (rowIndex.get(id)?.players || []).find(x => String(x.key).toLowerCase() === st.key);
    return `<a href="${esc(matchHref(id))}">${e ? `${esc(champName(e.champion))}, ` : ''}${esc(fmtShort.format(rowEnd(id, shift) || 0))}</a>`;
  };
  const cb = t.comebacks || [], th = t.throws || [];
  const swing = `<article class="pl-trend"><h3>Remontadas y tiradas</h3>
      <p class="hint">Remontada: ganar yendo su equipo 1.000 de oro por detrás al minuto 15. Tirada: perder yendo 1.000 por delante.</p>
      <div class="pl-swing"><div><span class="stat-k">Remontadas</span><b class="up">${cb.length}</b>${cb.length ? `<small>${[...cb].reverse().map(link).join(' · ')}</small>` : ''}</div>
      <div><span class="stat-k">Tiradas</span><b class="down">${th.length}</b>${th.length ? `<small>${[...th].reverse().map(link).join(' · ')}</small>` : ''}</div></div></article>`;
  paint(box, `<div class="pl-trends">${cards.map(c => `<article class="pl-trend"><h3>${esc(c.title)}</h3>${c.hint ? `<p class="hint">${esc(c.hint)}</p>` : ''}
      <div class="tr-rows">${c.rows.map(r => trendRow(r, color)).join('')}</div></article>`).join('')}${swing}</div>`);
}
let rowIndex = new Map();
const rowEnd = (id, shift) => { const r = rowIndex.get(id); return r ? r.end + shift : null; };

/* ---------- score chart and last games ---------- */
function gamesOf(stats, key, shift) {
  const out = [];
  for (const r of stats.rows || []) {
    const e = (r.players || []).find(x => String(x.key).toLowerCase() === key);
    if (e) out.push({ ...e, id: r.id, start: r.start + shift, end: r.end + shift, duration: r.duration, remake: r.remake, mvp: r.mvp, ace: r.ace });
  }
  return out; // newest first, like rows
}

// Pure: [[n, score]] in play order and the moving average of the last `w` scores.
export function scoreSeries(games, w = 5) {
  const scored = games.filter(g => !g.remake && g.score != null).sort((a, b) => a.start - b.start);
  const pts = scored.map((g, i) => [i + 1, g.score]);
  const avg = pts.map((p, i) => {
    const win = pts.slice(Math.max(0, i - w + 1), i + 1);
    return [p[0], Math.round((win.reduce((s, x) => s + x[1], 0) / win.length) * 10) / 10];
  });
  return { scored, pts, avg };
}

function renderScore(games, p, s) {
  const box = document.getElementById('pl-score');
  if (!box) return;
  if (st.chart) { st.chart.destroy(); st.chart = null; }
  st.scoreArgs = [games, p, s];
  // drawn when its tab is shown (a hidden box has no width to draw to)
  if (box.closest('[role="tabpanel"]')?.hidden) return;
  const { scored, pts, avg } = scoreSeries(games);
  if (!pts.length) { box.innerHTML = '<p class="empty">La nota aparece con la primera partida guardada.</p>'; return; }
  const g = s.global || {};
  box.innerHTML = `<div class="ch-legend legend"><span class="legend-item" style="--c:${p.color}"><i class="thin"></i>Nota de cada partida</span><span class="legend-item" style="--c:${p.color}"><i></i>Media de las últimas 5</span></div>
    <div id="pl-score-chart" class="chart"></div>
    <p class="hint note">Media del reto: <b>${dec(g.score)}</b> en ${g.games} ${g.games === 1 ? 'partida' : 'partidas'} · MVP ${g.mvp ?? 0} · ACE ${g.ace ?? 0}. La nota va de 0 a 10 y compara a cada jugador con los otros nueve de la partida.</p>`;
  st.chart = lineChart(box.querySelector('#pl-score-chart'), {
    series: [
      { id: 'game', name: 'Nota', color: p.color, muted: true, points: pts },
      { id: 'avg', name: 'Media últimas 5', color: p.color, emphasis: true, points: avg },
    ],
    x: { fmt: v => `${v}.ª`, step: pts.length > 24 ? 10 : pts.length > 10 ? 5 : 1 },
    y: { fmt: v => dec(v, v % 1 ? 1 : 0), zero: true },
    height: { wide: 260, narrow: 220 },
    label: `Nota de ${p.name} en cada partida del reto y su media de las últimas 5`,
    tip: (x, rows) => {
      const gm = scored[x - 1];
      return `<div class="tip-date">${x}.ª partida · ${esc(champName(gm.champion))} · ${esc(fmtShort.format(gm.end))} · ${gm.win ? 'Victoria' : 'Derrota'}</div>` + rows.map(rw =>
        `<div class="tip-row${rw.s.emphasis ? ' strong' : ''}"><span class="dot" style="--c:${rw.s.color}"></span><span>${esc(rw.s.name)}</span><span>${dec(rw.y)}</span></div>`).join('');
    },
  });
}

function renderGames(games, p) {
  const list = document.getElementById('pl-games');
  if (!list) return;
  const last = games.slice(0, st.shown);
  const more = document.getElementById('pl-more');
  if (more) {
    const left = games.length - last.length;
    paint(more, left > 0 ? `<button type="button" class="btn-link" data-more="${GAMES_PAGE}">Ver ${Math.min(GAMES_PAGE, left)} más</button>
      <button type="button" class="btn-link ghost" data-more="all">Ver las ${games.length}</button>` : '');
    more.onclick = e => {
      const b = e.target.closest('button[data-more]');
      if (!b) return;
      const from = Math.min(st.shown, games.length);
      st.shown = b.dataset.more === 'all' ? Infinity : st.shown + GAMES_PAGE;
      renderGames(games, p);
      // the buttons are drawn again (or gone): keep the focus on the same one, or on the first new game
      const again = more.querySelector(`button[data-more="${b.dataset.more}"]`);
      (again || list.querySelectorAll(':scope > li .cover')[from])?.focus({ preventScroll: !!again });
    };
  }
  if (!last.length) { paint(list, '<li><p class="empty">Aún no hay partidas guardadas de este jugador.</p></li>'); return; }
  paint(list, last.map(g => {
    const cls = g.remake ? 'remake' : g.win ? 'win' : 'loss';
    const res = g.remake ? 'Remake' : g.win ? 'Victoria' : 'Derrota';
    const kda = (g.k + g.a) / Math.max(1, g.d);
    const star = g.tag === 'MVP' ? '<span class="badge mvp">MVP</span>' : g.tag === 'ACE' ? '<span class="badge ace">ACE</span>' : '';
    return `<li class="game pl-game linked ${cls}">
      <a class="cover" href="${esc(matchHref(g.id))}" aria-label="${esc(`Ver partida: ${champName(g.champion)}, ${res.toLowerCase()}, ${ago(g.end)}`)}"></a>
      <span class="game-stripe"></span>
      ${champImg(g.champion)}
      <div class="game-main">
        <span class="game-line"><b>${champLink(g.champion, p.key)}</b></span>
        <span class="game-sub"><span class="res">${res}</span> · ${roleLink(g.role, p.key)} · ${Math.round((g.duration || 0) / 60)} min · ${esc(ago(g.end))}</span>
      </div>
      <div class="game-stat">${g.k}/${g.d}/${g.a}<small>${dec(kda)} KDA</small></div>
      <div class="game-stat hide-sm">${g.cs} CS<small>${fmtInt.format(g.damage || 0)} daño</small></div>
      <div class="game-stat pl-game-score">${g.score != null ? `<a class="score score-link" href="#/nota" title="Nota de la partida (0-10): cómo se calcula">${dec(g.score)}</a>` : '<span class="score muted">—</span>'}${star}</div>
    </li>`;
  }).join(''));
}

const fmtRecDay = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', timeZone: 'Europe/Madrid' });

/* ---------- su perfil y su beef (labels and duels from the compare page) ---------- */
function renderBeef(stats, key) {
  const box = document.getElementById('pl-beef');
  if (!box) return;
  const labels = assignLabels(labelPlayers(stats)).filter(x => x.key === key);
  const others = (store.view?.order || []).filter(o => String(o.key || '').toLowerCase() !== key && stats.players?.[String(o.key || '').toLowerCase()]);
  if (!labels.length && !others.length) { box.innerHTML = '<p class="empty">Las etiquetas y el cara a cara salen cuando haya partidas guardadas de al menos dos del reto.</p>'; return; }
  const duels = others.map(o => {
    const ok = String(o.key || '').toLowerCase();
    const d = duelOf(stats, key, ok);
    const vs = d.shared.filter(x => !x.same), together = d.shared.filter(x => x.same);
    const beat = vs.filter(x => x.ea.win).length, tw = together.filter(x => x.ea.win).length;
    const res = d.aWins > d.bWins ? 'up' : d.aWins < d.bWins ? 'down' : '';
    const games = [vs.length ? `⚔️ ${beat}–${vs.length - beat} en contra` : '', together.length ? `🤝 ${tw}V ${together.length - tw}D juntos` : ''].filter(Boolean).join(' · ');
    return `<li><a href="#/comparar?a=${encodeURIComponent(key)}&b=${encodeURIComponent(ok)}" style="--c:${o.color}">
      <span class="beef-vs">contra <b>${esc(o.name)}</b></span>
      <span class="beef-score ${res}">${d.aWins}–${d.bWins}</span>
      <small>${games || 'en estadísticas; nunca han coincidido'}</small></a></li>`;
  }).join('');
  // Where they stand in every label (1.º of N), best places first.
  const lp = labelPlayers(stats);
  const holders = new Map(assignLabels(lp).map(g => [g.label.id, g.key]));
  const places = LABELS.map(lb => {
    const r = labelRanking(lp, lb);
    const i = r.findIndex(x => x.key === key);
    return i < 0 ? null : { lb, i, n: r.length, v: r[i].v, own: holders.get(lb.id) === key };
  }).filter(Boolean).sort((a, b) => a.i - b.i || a.n - b.n);
  const placesHtml = places.length ? `<details class="lb-all"><summary>Su puesto en las ${places.length} etiquetas</summary>
      <ol class="pl-places">${places.map(x => `<li class="${x.own ? 'own' : ''}"><span class="lb-pos">${x.i + 1}.º<small>/${x.n}</small></span><span aria-hidden="true">${x.lb.emoji}</span>
        <span><a class="pl-lb" href="#/comparar?etiqueta=${esc(x.lb.id)}"><b>${esc(x.lb.name)}</b></a>${x.own ? ' 🏷️' : ''}<small>${esc((x.lb.rank || x.lb.why)(x.v))}</small></span></li>`).join('')}</ol>
      <p class="hint">🏷️ = la lleva. Toda la clasificación de cada una, en <a href="#/comparar">Comparar</a>.</p></details>` : '';
  // Their best game in each record, marked when it is also the record of the challenge.
  const keys = Object.keys(stats.players || {});
  const recs = recordsOf(stats.rows, keys);
  const shift = DEMO ? store.demoShift : 0;
  const recItems = RECORDS.map(rc => {
    const m = recs.get(rc.id), x = m?.get(key);
    if (!x) return '';
    const top = [...m.values()].reduce((b, y) => (!b || (y.v - b.v) * (rc.dir || 1) > 0 ? y : b), null);
    const isTop = top && top.v === x.v;
    return `<li class="${isTop ? (rc.shame ? 'rec-shame' : 'rec-top') : ''}"><a href="#/partida/${encodeURIComponent(x.r.id)}">${champImg(x.p.champion, 'champ sm', 28)}
      <span><small>${esc(rc.l)}${isTop ? ' · récord del reto' : ''}</small><b>${esc(rc.f(x.v))}</b> <small>${esc(champName(x.p.champion))} · ${esc(fmtRecDay.format(x.r.end + shift))}</small></span></a></li>`;
  }).join('');
  const recHtml = recItems ? `<h3 class="cmp-sub pl-sub">Sus récords</h3><ul class="pl-recs">${recItems}</ul>` : '';
  box.innerHTML = `${labels.length ? `<ul class="beef-labels">${labels.map(g => `<li><span aria-hidden="true">${g.label.emoji}</span><span><a class="pl-lb" href="#/comparar?etiqueta=${esc(g.label.id)}"><b>${esc(g.label.name)}</b></a><small>${esc(g.label.why(g.value))}</small></span></li>`).join('')}</ul>` : ''}
    ${placesHtml}
    ${duels ? `<h3 class="cmp-sub pl-sub">Contra cada uno</h3><ul class="beef-duels">${duels}</ul><p class="hint">Estadísticas que gana y pierde contra cada uno, y cómo les va cuando coinciden (toca para ver el cara a cara completo).</p>` : ''}
    ${recHtml}`;
}

/* ---------- page ---------- */
function render(root, params, full = true) {
  const v = store.view;
  const key = String(params.key || '').toLowerCase();
  if (!v) {
    root.innerHTML = `<section class="block">${store.error ? '<p class="empty">No se pudieron cargar los datos.</p>' : loadingHtml('Cargando…', 4)}</section>`;
    st.key = null;
    return;
  }
  const p = v.players.find(x => String(x.key || '').toLowerCase() === key);
  if (!p) {
    root.innerHTML = `<section class="block"><div class="block-head"><h2>Jugador</h2></div>
      <p class="empty">No hay ningún jugador del reto con la clave «${esc(params.key)}». <a href="#/">Volver a la portada</a></p></section>`;
    st.key = null;
    return;
  }
  if (st.key !== key || !root.querySelector('#pl-top')) {
    st.key = key;
    st.drawn = null;
    st.shown = GAMES_PAGE;
    if (st.chart) { st.chart.destroy(); st.chart = null; }
    root.innerHTML = shell(p);
  }
  const stats = st.stats;
  const s = stats?.players?.[key] || null;
  const shift = DEMO ? store.demoShift : 0;
  const roster = root.querySelector('#pl-roster');
  const rosterNow = rosterHtml(v, key, true);
  if (st.rosterEl !== roster || st.roster !== rosterNow) { roster.innerHTML = rosterNow; st.rosterEl = roster; st.roster = rosterNow; rosterPanel(root); }
  const top = root.querySelector('#pl-top');
  const body = root.querySelector('#pl-body'), wait = root.querySelector('#pl-wait');
  // Until stats.json is here (or when it has nothing of this player) the tabs wait hidden and
  // the header says why.
  const waiting = html => { body.hidden = true; paint(wait, html); };
  if (!stats && st.error?.code === NO_MATCH_DATA) {
    // nothing downloaded yet: the header and the card from state.json, plus the notice
    paint(top, `${topHtml(p, s, shift)}${playerCard(p)}`);
    waiting(`<p class="empty">${esc(st.error.message)} Entonces salen aquí sus estadísticas a fondo.</p>`);
    return;
  }
  if (stats && !s) {
    paint(top, topHtml(p, s, shift));
    waiting('<p class="empty">Aún no hay partidas guardadas de este jugador: sus estadísticas aparecen con la primera.</p>');
    return;
  }
  paint(top, topHtml(p, s, shift));
  if (!stats) {
    waiting(st.error ? `<p class="empty">No se pudo leer stats.json (${esc(st.error.message)}).</p>` : loadingHtml('Cargando estadísticas…', 4));
    return;
  }
  if (!full && st.drawn === stats) {
    // periodic repaint: header, tables, trends and last games (champion names may have just
    // loaded); the map and the chart stay as they are
    renderTables(s);
    renderGames(gamesOf(stats, key, shift), p);
    renderTrends(s, stats.group || {}, shift, p.color);
    return;
  }
  st.drawn = stats;
  paint(wait, '');
  body.hidden = false;
  rowIndex = new Map((stats.rows || []).map(r => [r.id, r]));
  const group = stats.group || {};
  paint(root.querySelector('#pl-stats'), groupsHtml(s.global || {}, group.global));
  renderBeef(stats, key);
  renderTables(s);
  renderMap(s, stats.mapCell || 500);
  renderTrends(s, group, shift, p.color);
  const games = gamesOf(stats, key, shift);
  renderScore(games, p, s);
  renderGames(games, p);
}

let lastRoot = null, lastParams = null;
function onKey(e) {
  if (lastRoot && e.target.closest?.('.pl-body > [role="tablist"]')) tabKey(e, id => setPanel(lastRoot, id));
}
function onClick(e) {
  const tab = e.target.closest('.pl-body > [role="tablist"] [role="tab"]');
  if (tab && lastRoot) {
    if (tab.dataset.panel !== st.panel) setPanel(lastRoot, tab.dataset.panel);
    return;
  }
  const layer = e.target.closest('[data-layer]');
  if (layer && LAYERS[layer.dataset.layer]) {
    st.layer = layer.dataset.layer;
    const s = st.stats?.players?.[st.key];
    if (s) renderMap(s, st.stats.mapCell || 500);
    document.querySelector(`[data-layer="${st.layer}"]`)?.focus();
    return;
  }
  const th = e.target.closest('.th-sort');
  if (th) {
    const id = th.dataset.table, k = th.dataset.k;
    const [ck, cd] = st.sort[id];
    st.sort[id] = [k, ck === k ? -cd : k === 'name' ? 1 : -1];
    const s = st.stats?.players?.[st.key];
    if (s) renderTables(s);
    document.querySelector(`.th-sort[data-table="${id}"][data-k="${k}"]`)?.focus();
  }
}

export const playerPage = {
  title: 'Jugador',
  mount(root, params) {
    lastRoot = root; lastParams = params;
    st.key = null;
    st.panel = plSection(params.query);
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKey);
    render(root, params);
    loadStats().then(s => { st.stats = s; st.error = null; }).catch(e => { st.error = e; })
      .finally(() => { if (lastRoot === root && lastParams === params) render(root, params); });
  },
  update(root, params) {
    lastParams = params;
    // stats.json is refreshed with the same period as state.json
    loadStats().then(s => {
      if (s === st.stats) return;
      // first stats.json after an empty state: rebuild the page so the hidden sections come back
      if (!st.stats) st.key = null;
      st.stats = s;
      st.error = null;
      // the user may have left the page while stats.json was downloading
      if (lastRoot === root && lastParams === params) keepUi(root, () => render(root, params, false));
    }).catch(() => {});
    keepUi(root, () => render(root, params, false));
  },
  unmount() {
    if (lastRoot) { lastRoot.removeEventListener('click', onClick); lastRoot.removeEventListener('keydown', onKey); }
    if (st.chart) { st.chart.destroy(); st.chart = null; }
    lastRoot = null; lastParams = null; st.key = null;
  },
};

