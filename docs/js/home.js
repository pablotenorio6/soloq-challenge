// Home page (#/): the climb (standings and race in one tower), «El parte» (headlines of the last 24 h),
// evolution chart, awards and head to head. The full player cards live on #/jugador/<clave> (playerCard is still used there
// while no match file has been downloaded).
import {
  $, esc, pct, sign, dirOf, fmtDate, fmtDateTime, ago, playerHref, playerLink, champLink, roleLink, historyHref,
  TIERS, TIER_ES, TIER_SHORT, DIVS, MASTER_FLOOR, POS_ES, MULTI_ES, MIN_GAMES,
  tierIdx, rankName, rankFull, scoreName, tierAt, tierClass,
  champName, champImg, avatar, champStats, store, dataFile, loadingHtml, DEMO, loadJson,
} from './shared.js';
import { keepUi } from './keep.js';
import {
  TZ, madridMidnight, perMinute, pentaCount, roleStats, lpSince,
  gameRecords, busiestDay, groupChampion, headToHead,
} from './stats.js';
import { loadStats } from './matches.js';
import { liveLine, liveGames } from './live.js';
import { headlines } from './news.js';
import { fetchClips } from './clips.js';
import { assignLabels, labelPlayers } from './compare.js';

const SKELETON = `
    <section class="block live-games-block" aria-label="Partidas en directo" id="live-games" hidden></section>

    <section class="block" aria-labelledby="race-h">
      <div class="block-head">
        <h2 id="race-h">La escalada</h2>
        <p class="hint">Cada uno sale del rango que le dio Riot al acabar sus partidas de clasificación (la marca fina). Gana quien esté más alto cuando acabe el reto.</p>
      </div>
      <div id="race" class="race">${loadingHtml('Cargando…', 4)}</div>
      <p id="race-note" class="hint note" hidden></p>
    </section>

    <section class="block parte-block" aria-labelledby="news-h">
      <div class="block-head">
        <h2 id="news-h">El parte</h2>
        <p class="hint">Lo que ha pasado en las últimas 24 horas. Toca un titular para ver la partida o al jugador.</p>
      </div>
      <ol id="news" class="news"></ol>
      <p class="more" id="news-more" hidden></p>
    </section>

    <section class="block" aria-labelledby="hl-h" id="hl-block" hidden>
      <div class="block-head">
        <h2 id="hl-h">Las etiquetas</h2>
        <p class="hint">Lo que dicen los números de cada uno. Toca una para ver cómo va cada uno en ella.</p>
      </div>
      <div id="hl" class="hl"></div>
    </section>

    <section class="block" aria-labelledby="chart-h">
      <div class="block-head">
        <h2 id="chart-h">Evolución</h2>
        <div id="legend" class="legend"></div>
      </div>
      <div id="chart" class="chart"></div>
      <p id="chart-note" class="hint note" hidden></p>
    </section>

    <section class="block" aria-labelledby="awards-h">
      <div class="block-head">
        <h2 id="awards-h">Premios del reto</h2>
        <p class="hint">Se recalculan con cada partida.</p>
      </div>
      <div id="awards" class="awards"></div>
      <p class="more" id="awards-more" hidden></p>
    </section>

    <section class="block" aria-labelledby="h2h-h" id="h2h-block">
      <div class="block-head">
        <h2 id="h2h-h">Cara a cara</h2>
        <p class="hint">Partidas en las que coincidieron dos del reto, en el mismo equipo o en contra.</p>
      </div>
      <div id="h2h" class="h2h"></div>
    </section>

`;

const AWARDS_SHOWN = 8;
// The most eye-catching awards go first; the rest follow in their usual order.
const AWARD_ORDER = ['Ascensor', 'En caída libre', 'Carnicero', 'Multikill', 'Imparable', 'Tilt máximo', 'Mejor nota media', 'El rey de la línea', 'Donante oficial', 'El más viciado'];
let awardsOpen = false; // kept while the tab is open, so «atrás» finds the list as it was
const awardsDrawn = { box: null, sig: '' };
let statsData = null; // stats.json, for the awards that need it (loaded after the first paint)
let clipsData = null; // clips.json, for the headlines (only when there are clips)
let pickemCfg = null; // pickem.json, for the «the pickem closes in…» headline
let chartWidth = 0;
let resizeObs = null;

const fmtInt = new Intl.NumberFormat('es-ES');
const dec = (x, n = 1) => x.toFixed(n).replace('.', ','); // Spanish decimal comma
const fmtDur = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const matchHref = id => `#/partida/${encodeURIComponent(id)}`;
const fmtDayEs = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', timeZone: TZ });
const dayLabel = ms => fmtDayEs.format(ms); // calendar days are Spain days
const fmtHourEs = new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: TZ });

// The evolution chart runs from the start to now (not to the end), so the first days are not
// squeezed into a corner; MIN_SPAN keeps it readable in the first hours.
const HOUR_MS = 36e5;
const MIN_SPAN = 6 * HOUR_MS;
const TICK_STEPS = [1, 2, 3, 6, 12, 24, 48, 72, 168, 336].map(h => h * HOUR_MS);
// Pure: time axis ticks between t0 and t1, at most `max`, on whole hours or days of Spain.
export function timeTicks(t0, t1, max) {
  const step = TICK_STEPS.find(x => (t1 - t0) / x <= max) || TICK_STEPS[TICK_STEPS.length - 1];
  const ticks = [];
  let first = madridMidnight(t0);
  // steps of whole days start at the first midnight inside the range (the one before t0 would be
  // dropped and leave the axis a whole step short: a single tick on a two-week phone chart)
  if (first < t0 && step >= 24 * HOUR_MS) first = madridMidnight(first + 36 * HOUR_MS);
  for (let t = first; t <= t1; t += step) if (t >= t0) ticks.push(t);
  const label = t => (step >= 24 * HOUR_MS || madridMidnight(t) === t ? dayLabel(t) : fmtHourEs.format(t));
  return ticks.map(t => ({ t, label: label(t) }));
}

// Writes html into el only when it changed (the page repaints every minute and on every data
// refresh), and gives the focus back to the same link or button if it was inside: a keyboard
// user reading the standings is not thrown back to the top of the page by a repaint.
const drawn = new WeakMap();
export function paint(el, html) {
  if (!el || drawn.get(el) === html) return;
  const a = document.activeElement;
  let was = null;
  if (a && a !== el && el.contains(a)) {
    const href = a.getAttribute('href');
    const same = [...el.querySelectorAll(a.tagName)].filter(x => x.getAttribute('href') === href && x.id === a.id);
    was = { tag: a.tagName, id: a.id, href, i: same.indexOf(a) };
  }
  el.innerHTML = html;
  drawn.set(el, html);
  if (!was) return;
  const same = [...el.querySelectorAll(was.tag)].filter(x => x.getAttribute('href') === was.href && x.id === was.id);
  same[Math.max(0, was.i)]?.focus({ preventScroll: true });
}

/* ---------- la escalada ---------- */
// The standings and the climb in one tower. The lanes (from the start rank to the current one, on the
// shared league axis) are stacked with nothing between them, so they read as a single chart; the
// figures sit in columns on both sides, named once at the top. Below 1200px the columns do not fit:
// the chart keeps the name and the rank, and the figures go to their own list under it (.figs).
function renderRace(v) {
  const box = $('#race');
  const note = $('#race-note');
  note.hidden = !v.players.some(p => p.deltaEst);
  note.textContent = '≈ LP estimados. Riot no da los LP de cada partida, así que el rango de inicio se calcula deshaciendo las partidas jugadas antes del primer registro con los LP que suele ganar y perder cada jugador. Se afina solo a medida que jugáis.';

  // Nobody ranked yet: the lanes keep a Bronze to Gold backdrop and say why they are empty.
  const pts = v.order.flatMap(p => [p.current, p.base?.score]).filter(s => s != null);
  const lo = pts.length ? Math.max(0, Math.floor((Math.min(...pts) - 60) / 400) * 400) : 400;
  let hi = pts.length ? Math.max(...pts) + 60 : 1600;
  hi = hi > MASTER_FLOOR ? Math.ceil(hi / 100) * 100 : Math.ceil(hi / 400) * 400;
  if (hi - lo < 800) hi = lo + 800;
  const X = s => ((s - lo) / (hi - lo)) * 100;

  const bands = [];
  for (let s = lo; s < hi; s += 400) {
    if (s >= MASTER_FLOOR) { bands.push({ from: s, to: hi, tier: 'MASTER', label: 'Master+' }); break; }
    const tier = TIERS[s / 400];
    bands.push({ from: s, to: Math.min(s + 400, hi), tier, label: TIER_ES[tier] });
  }
  const at = b => `left:${X(b.from)}%;width:${X(b.to) - X(b.from)}%`;
  let ticks = '';
  for (let s = lo + 100; s < Math.min(hi, MASTER_FLOOR); s += 100) {
    if (s % 400) ticks += `<span class="tick" style="left:${X(s)}%"></span>`;
  }
  const backdrop = bands.map(b => `<div class="band ${tierClass(b.tier)}" style="${at(b)}"></div>`).join('');
  const axis = `<div class="axis-track">${bands.map(b =>
    `<span class="axis-label ${tierClass(b.tier)}" style="${at(b)}"><span class="full">${esc(b.label)}</span><span class="short">${esc(b.tier === 'MASTER' ? 'M+' : TIER_SHORT[b.tier])}</span></span>`).join('')}</div>`;
  // the column names are for the eye: every figure carries its own label for screen readers
  const head = `<div class="race-head" aria-hidden="true"><span class="h-who">Jugador</span><span class="wide-only">Partidas</span>${axis}
    <span class="h-now">Rango y LP ganados</span><span class="wide-only">Salida, MMR, racha y última</span></div>`;
  const figsHead = `<div class="figs-head" aria-hidden="true"><span>Jugador</span><span>Salida</span><span>MMR</span><span>Partidas</span><span>Winrate</span><span>KDA</span><span>Racha</span><span>Última</span></div>`;

  const rows = v.order.map(p => raceRow(v, p, X, backdrop, ticks));
  // The whole row opens the player page (the links inside keep their own target).
  box.onclick = e => {
    if (e.target.closest('a, button')) return;
    const row = e.target.closest('[data-href]');
    if (row) location.hash = row.dataset.href;
  };
  paint(box, `${head}<ol class="lanes">${rows.map(r => r.lane).join('')}</ol>
    <div class="figs">${figsHead}<ul>${rows.map(r => r.figs).join('')}</ul></div>`);
}

function laneTrack(p, X, backdrop, ticks) {
  if (p.current == null) {
    const note = p.error ? esc(p.error) : 'Sin clasificar: jugando partidas de clasificación';
    return `<div class="lane-track"><div class="bands">${backdrop}${ticks}</div><div class="lane-note">${note}</div></div>`;
  }
  const x = X(p.current);
  const b = p.base ? X(p.base.score) : x;
  const dir = p.delta == null ? 'flat' : dirOf(p.delta);
  const label = `${p.name}: ${rankFull(p.rank)}${p.delta != null ? `, ${p.deltaEst ? 'unos ' : ''}${sign(p.delta)} LP desde ${rankFull(p.base.rank)}` : ''}`;
  return `<div class="lane-track" role="img" aria-label="${esc(label)}"><div class="bands">${backdrop}${ticks}</div>
      <div class="lane-bar ${dir}" style="left:${Math.min(x, b)}%;width:${Math.abs(x - b)}%"></div>
      ${p.base ? `<div class="lane-start${p.deltaEst ? ' est' : ''}" style="left:${b}%"></div>` : ''}
      ${avatar(p, p.live ? 'on-air' : '', `left:${x}%`)}</div>`;
}

// One player, twice: the row of the chart (with its side columns on a wide screen) and the row of the
// figures list that replaces those columns on a narrower one. CSS shows one or the other.
function raceRow(v, p, X, backdrop, ticks) {
  const r = p.rank;
  const none = (title = '') => `<span class="muted"${title ? ` title="${esc(title)}"` : ''}>—</span>`;
  const tierText = (rank, title, more = '') => `<span class="tier-text ${tierClass(rank.tier)}" title="${esc(title)}">${esc(rankName(rank))}</span><small>${rank.lp} LP${more}</small>`;
  const st = p.streak.current;
  const lastGame = p.all[p.all.length - 1];
  const startTitle = p.base?.placed
    ? `Rango al acabar sus partidas de clasificación: ${fmtDateTime.format(p.base.placed)}`
    : p.baseLabel;
  const n = p.games.length;
  const cell = (k, label, html) => `<div class="fig s-${k}"><span class="fig-label">${esc(label)}</span><div class="fig-value">${html}</div></div>`;
  const start = cell('start', 'Salida', p.base
    ? `${p.deltaEst ? '≈ ' : ''}${tierText(p.base.rank, startTitle, p.base.placed ? `, ${esc(dayLabel(p.base.placed))}` : '')}` : none());
  const mmr = cell('mmr', 'MMR', p.elo
    ? tierText(p.elo.rank, `Estimado: Riot no da el MMR. Mediana de rango de cada partida sin contar a los del reto, media de sus últimas ${p.elo.n}`)
    : none('Aún no hay rangos de sus partidas: se rellenan solos en las próximas actualizaciones'));
  const games = cell('games', 'Partidas', n
    ? `<a class="games-link" href="${esc(historyHref({ jugador: p.key }))}" title="Ver sus partidas"><b class="games-total">${n}</b> <small>${p.wins}V ${p.losses}D</small></a>` : '<b class="games-total muted">0</b>');
  const wr = cell('wr', 'Winrate', p.wr != null ? pct(p.wr) : none());
  const kda = cell('kda', 'KDA', p.kda != null ? dec(p.kda, 2) : none());
  const streak = cell('streak', 'Racha', st && st.n >= 2
    ? `<span class="chip ${st.win ? 'win' : 'loss'}" title="${st.n} ${st.win ? 'victorias' : 'derrotas'} seguidas">${st.n}${st.win ? 'V' : 'D'}</span>` : none());
  const last = cell('last', 'Última', lastGame
    ? `<a class="quiet" href="${esc(matchHref(lastGame.id))}" title="Ver su última partida">${esc(ago(lastGame.end))}</a>` : none());

  const isLast = p === v.lastPlace;
  const lastTag = isLast ? '<a class="last-tag" href="#/normas" title="Último de la clasificación: le toca el castigo si acaba aquí">Último</a>' : '';
  const who = `<b class="lane-name">${playerLink(p, null, 'plain')}${lastTag}</b><small>${esc(p.riotId)}</small>`;
  const extra = `${p.error && p.current != null ? `<div class="err">${esc(p.error)}</div>` : ''}${liveLine(p)}`;
  const foot = extra ? `<div class="lane-foot">${extra}</div>` : '';
  const cls = ['lane', p.pos === 1 ? 'leader' : '', isLast ? 'last-place' : ''].filter(Boolean).join(' ');
  const attrs = `data-href="${esc(playerHref(p))}" style="--c:${p.color}"`;
  const lane = `<li class="${cls}${foot ? ' has-foot' : ''}" ${attrs}>
    <span class="lane-pos">${p.pos ?? '—'}</span>
    <div class="lane-who">${who}</div>
    <div class="lane-figs f-games">${games}${wr}${kda}</div>
    ${laneTrack(p, X, backdrop, ticks)}
    <div class="lane-now">${r
      ? `<span class="nowrap"><span class="tier-badge ${tierClass(r.tier)}">${esc(rankName(r))}</span><span class="lp">${r.lp} LP</span></span>`
      : '<span class="muted">Sin clasificar</span>'}${p.delta == null ? ''
      : `<span class="lane-delta ${dirOf(p.delta)}" title="LP ${p.delta < 0 ? 'perdidos' : 'ganados'} desde el inicio"><span class="big">${p.deltaEst ? '≈' : ''}${sign(p.delta)}</span> <small>LP</small></span>`}</div>
    <div class="lane-figs f-form">${start}${mmr}${streak}${last}</div>
    ${foot}
  </li>`;
  const figs = `<li class="figs-row" ${attrs}><div class="lane-who">${who}</div>${start}${mmr}${games}${wr}${kda}${streak}${last}${foot}</li>`;
  return { lane, figs };
}

/* ---------- evolución ---------- */
function renderChart(v) {
  const box = $('#chart'), legend = $('#legend');
  const ps = v.order.filter(p => p.series.length);
  paint(legend, ps.map(p => `<a class="legend-item" href="${playerHref(p)}" style="--c:${p.color}"><i></i>${esc(p.name)}</a>`).join(''));
  const note = $('#chart-note');
  const notes = [];
  if (ps.some(p => p.base?.placed)) notes.push('Cada línea arranca (aro) cuando ese jugador acabó sus partidas de clasificación: hasta entonces Riot no le da rango.');
  if (ps.some(p => p.deltaEst)) notes.push('Tramo discontinuo: estimado con las victorias y derrotas de cada uno, porque aún no se registraba su rango.');
  note.hidden = !notes.length;
  note.textContent = notes.join(' ');
  if (!ps.length) {
    box.innerHTML = '<p class="empty">La gráfica aparece cuando empiece el reto y haya rangos registrados.</p>';
    return;
  }
  const W = Math.max(300, Math.floor(box.clientWidth || 800));
  chartWidth = W;
  const narrow = W < 560;
  const H = narrow ? 260 : 330;
  const m = { l: narrow ? 66 : 96, r: 12, t: 12, b: 30 };
  const t0 = v.start, t1 = Math.min(v.end, Math.max(v.now, v.start + MIN_SPAN));
  const vals = ps.flatMap(p => p.series.map(x => x.s));
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(40, (hi - lo) * 0.1);
  lo = Math.max(0, Math.floor((lo - pad) / 100) * 100);
  hi = Math.ceil((hi + pad) / 100) * 100;
  const range = hi - lo;
  const X = t => m.l + ((t - t0) / (t1 - t0)) * (W - m.l - m.r);
  const Y = s => m.t + (1 - (s - lo) / range) * (H - m.t - m.b);
  const names = narrow ? TIER_SHORT : TIER_ES;
  const out = [];

  for (let s = Math.floor(lo / 400) * 400; s < hi; s += 400) {
    const a = Math.max(s, lo), b = s >= MASTER_FLOOR ? hi : Math.min(s + 400, hi);
    out.push(`<rect class="g-band ${tierClass(tierAt(s))}" x="${m.l}" y="${Y(b)}" width="${W - m.l - m.r}" height="${Y(a) - Y(b)}" style="fill:var(--tier)"/>`);
    if (s >= MASTER_FLOOR) break;
  }
  const nowX = X(Math.min(Math.max(v.now, t0), t1));
  if (v.now < t1) {
    out.push(`<rect class="g-future" x="${nowX}" y="${m.t}" width="${W - m.r - nowX}" height="${H - m.t - m.b}"/>`);
    if (W - m.r - nowX > 90) out.push(`<text class="g-future-label" x="${(nowX + W - m.r) / 2}" y="${m.t + 18}" text-anchor="middle">Por jugar</text>`);
  }
  const step = range <= 1200 ? 100 : 400;
  for (let s = Math.ceil(lo / step) * step; s <= hi; s += step) {
    const major = s % 400 === 0 && s <= MASTER_FLOOR;
    let label = '';
    if (s >= MASTER_FLOOR) label = s === MASTER_FLOOR ? 'Master' : `M+${s - MASTER_FLOOR}`;
    else if (major) label = `${names[TIERS[s / 400]]} IV`;
    else if (range <= 900) label = `${names[TIERS[Math.floor(s / 400)]]} ${DIVS[(s % 400) / 100]}`;
    const y = Y(s);
    out.push(`<line class="g-grid${major ? ' major' : ''}" x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}"/>`);
    if (label) out.push(`<text class="g-label${major ? ' major' : ''}" x="${m.l - 8}" y="${y + 4}" text-anchor="end">${esc(label)}</text>`);
  }
  for (const { t, label } of timeTicks(t0, t1, narrow ? 5 : 7)) {
    const x = X(t);
    const anchor = x - m.l < 24 ? 'start' : W - m.r - x < 24 ? 'end' : 'middle';
    out.push(`<line class="g-grid" x1="${x}" x2="${x}" y1="${H - m.b}" y2="${H - m.b + 4}"/>`);
    out.push(`<text class="g-label" x="${x}" y="${H - 8}" text-anchor="${anchor}">${esc(label)}</text>`);
  }
  if (v.now > t0 && v.now < t1) out.push(`<line class="g-now" x1="${nowX}" x2="${nowX}" y1="${m.t}" y2="${H - m.b}"/>`);
  // Steps: a rank holds until the next reading. A straight line between two readings would draw days
  // without playing as a slow climb, and disagree with the box under the pointer.
  const path = pts => pts.map((pt, i) => (i ? `H${X(pt.t).toFixed(1)}V${Y(pt.s).toFixed(1)}` : `M${X(pt.t).toFixed(1)},${Y(pt.s).toFixed(1)}`)).join('');
  for (const p of [...ps].reverse()) {
    const pts = p.series;
    const k = pts.reduce((lastEst, pt, i) => (pt.est ? i : lastEst), -1); // último punto estimado
    const solid = k >= 0 ? pts.slice(k + 1) : pts;
    const last = pts[pts.length - 1];
    if (k >= 0) out.push(`<path class="g-line est" d="${path(pts.slice(0, k + 2))}" style="stroke:${p.color}"/>`);
    if (solid.length >= 2) out.push(`<path class="g-line" d="${path(solid)}" style="stroke:${p.color}"/>`);
    if (p.base?.placed) out.push(`<circle class="g-start" cx="${X(pts[0].t).toFixed(1)}" cy="${Y(pts[0].s).toFixed(1)}" r="4" style="stroke:${p.color}"/>`);
    out.push(`<circle class="g-dot" cx="${X(last.t).toFixed(1)}" cy="${Y(last.s).toFixed(1)}" r="5" style="fill:${p.color}"/>`);
  }
  out.push(`<line class="g-guide" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" visibility="hidden"/>`);
  out.push(`<rect class="g-hover" x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent"/>`);
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Evolución del rango de cada jugador desde el inicio del reto hasta ahora">${out.join('')}</svg><div class="tip" hidden></div>`;

  const svg = box.querySelector('svg'), tip = box.querySelector('.tip'), guide = svg.querySelector('.g-guide');
  const tMax = Math.min(v.now, t1);
  const hide = () => { tip.hidden = true; guide.setAttribute('visibility', 'hidden'); };
  hideChartTip = hide;
  const move = e => {
    const r = svg.getBoundingClientRect();
    const px = (e.clientX - r.left) * (W / r.width);
    const t = t0 + ((px - m.l) / (W - m.l - m.r)) * (t1 - t0);
    if (t < t0 || t > tMax) { hide(); return; }
    const rows = ps.map(p => {
      let val = null, est = false;
      for (const pt of p.series) { if (pt.t <= t) { val = pt.s; est = !!pt.est; } else break; }
      return { p, val, est };
    }).filter(x => x.val != null).sort((a, b) => b.val - a.val);
    // before anyone's first reading there is nothing to tell: no empty box with just a date
    if (!rows.length) { hide(); return; }
    const gx = X(t);
    guide.setAttribute('x1', gx); guide.setAttribute('x2', gx); guide.setAttribute('visibility', 'visible');
    tip.innerHTML = `<div class="tip-date">${esc(fmtDateTime.format(t))}</div>` + rows.map(x =>
      `<div class="tip-row"><span class="dot" style="--c:${x.p.color}"></span><span>${esc(x.p.name)}</span><span>${x.est ? '≈ ' : ''}${esc(scoreName(x.val))}</span></div>`).join('');
    tip.hidden = false;
    const left = (gx / W) * r.width, tw = tip.offsetWidth;
    tip.style.left = `${left + 14 + tw > r.width ? Math.max(0, left - 14 - tw) : left + 14}px`;
  };
  svg.addEventListener('pointermove', move);
  // a tap on a phone opens the box (no pointermove without a drag); a finger "leaves" as soon as it
  // lifts, so on touch the box stays until the next tap outside the chart (like charts.js)
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') hide(); });
}
let hideChartTip = null;
document.addEventListener('pointerdown', e => {
  if (hideChartTip && !e.target.closest?.('#chart')) hideChartTip();
});

/* ---------- premios ---------- */
// Last game of a player's longest winning (win = true) or losing streak.
export function streakEnd(games, win) {
  let best = 0, run = 0, end = null;
  for (const g of games) {
    run = g.win === win ? run + 1 : 0;
    if (run > best) { best = run; end = g; }
  }
  return end;
}

function renderAwards(v) {
  const cards = [];
  // opts: { href, link, valueHtml } — href/link: the card's own link (a game, the history, #/nota)
  const add = (title, desc, p, value, extra = '', href = '', link = 'Ver partida', valueHtml = '') => cards.push({ title, desc, p, value, extra, href, link, valueHtml });
  const best = (arr, f) => arr.reduce((b, x) => (b == null || f(x) > f(b) ? x : b), null);
  const played = v.players.filter(p => p.games.length);
  const mine = p => historyHref({ jugador: p.key });

  if (played.length) {
    const g = best(played, p => p.games.length);
    add('El más viciado', 'Más partidas en el reto', g, `${g.games.length} ${g.games.length === 1 ? 'partida' : 'partidas'}`, `${g.wins}V ${g.losses}D`, mine(g), 'Ver sus partidas');
    const elig = played.filter(p => p.games.length >= MIN_GAMES);
    if (elig.length) {
      const w = best(elig, p => p.wr);
      add('Francotirador', `Mejor winrate (mín. ${MIN_GAMES} partidas)`, w, pct(w.wr), `${w.wins}V ${w.losses}D`);
      const k = best(elig, p => p.kda);
      add('Manos limpias', `Mejor KDA (mín. ${MIN_GAMES} partidas)`, k, dec(k.kda, 2), `${dec(k.avg.k)} / ${dec(k.avg.d)} / ${dec(k.avg.a)} de media`);
      const f = best(elig.filter(p => p.csm != null), p => p.csm);
      if (f) add('Granjero', 'Más CS por minuto', f, `${dec(f.csm)} CS/min`);
      const e = best(elig.filter(p => p.vpm != null), p => p.vpm);
      if (e) add('Ojo de halcón', 'Más visión por minuto', e, `${dec(e.vpm, 2)} /min`);
    }
    const ws = best(played, p => p.streak.bestW);
    if (ws.streak.bestW >= 2) { const last = streakEnd(ws.games, true); add('Imparable', 'Racha de victorias más larga', ws, `${ws.streak.bestW} seguidas`, '', last ? matchHref(last.id) : '', 'Ver la última de la racha'); }
    const ls = best(played, p => p.streak.bestL);
    if (ls.streak.bestL >= 2) { const last = streakEnd(ls.games, false); add('Tilt máximo', 'Racha de derrotas más larga', ls, `${ls.streak.bestL} seguidas`, '', last ? matchHref(last.id) : '', 'Ver la última de la racha'); }
  }
  const movers = v.players.filter(p => p.delta != null);
  if (movers.length) {
    const up = best(movers, p => p.delta);
    const fromTo = p => `${rankName(p.base.rank)} → ${rankName(p.rank)}${p.deltaEst ? ' (inicio estimado)' : ''}`;
    if (up.delta > 0) add('Ascensor', 'Más LP subidos desde el inicio', up, `${up.deltaEst ? '≈' : ''}+${up.delta} LP`, fromTo(up));
    const dn = best(movers, p => -p.delta);
    if (dn.delta < 0) add('En caída libre', 'Más LP perdidos desde el inicio', dn, `${dn.deltaEst ? '≈' : ''}${sign(dn.delta)} LP`, fromTo(dn));
  }
  const all = played.flatMap(p => p.games.map(g => ({ p, g })));
  if (all.length) {
    const line = x => `${champName(x.g.champion)} · ${x.g.kills}/${x.g.deaths}/${x.g.assists} · ${fmtDate.format(x.g.end)}`;
    const kk = best(all, x => x.g.kills);
    add('Carnicero', 'Más kills en una partida', kk.p, `${kk.g.kills} kills`, line(kk), matchHref(kk.g.id));
    const dd = best(all, x => x.g.deaths);
    add('Donante oficial', 'Más muertes en una partida', dd.p, `${dd.g.deaths} muertes`, line(dd), matchHref(dd.g.id));
    const mk = best(all, x => x.g.multikill || 0);
    if ((mk.g.multikill || 0) >= 3) add('Multikill', 'La mayor del reto', mk.p, MULTI_ES[Math.min(5, mk.g.multikill)], line(mk), matchHref(mk.g.id));
  }
  newAwards(played, add);
  for (const a of statsAwards(statsData, v.players)) add(a.title, a.desc, a.p, a.value, a.extra, a.href, a.link);

  const rank = c => { const i = AWARD_ORDER.indexOf(c.title); return i < 0 ? AWARD_ORDER.length : i; };
  const sorted = cards.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map(x => x.c);
  const box = $('#awards'), more = $('#awards-more');
  const html = sorted.length
    ? sorted.map((c, i) => `<article class="award${i >= AWARDS_SHOWN ? ' extra' : ''}"${i >= AWARDS_SHOWN && !awardsOpen ? ' hidden' : ''}><h3>${esc(c.title)}</h3><p class="award-desc">${esc(c.desc)}</p>
        <div class="award-win">${playerLink(c.p, avatar(c.p, 'sm'), 'av-link')}${playerLink(c.p, null, 'award-who')}</div>
        <div class="award-value">${c.valueHtml || esc(c.value)}</div>${c.extra ? `<p class="award-extra">${esc(c.extra)}</p>` : ''}${c.href ? `<a class="award-link" href="${esc(c.href)}">${esc(c.link || 'Ver partida')}</a>` : ''}</article>`).join('')
    : '<p class="empty">Los premios aparecen con las primeras partidas del reto.</p>';
  // the minute-by-minute repaint leaves the cards alone when nothing changed (keeps focus)
  const sig = `${awardsOpen}|${html}`;
  if (awardsDrawn.box === box && awardsDrawn.sig === sig) return;
  const refreshed = awardsDrawn.box === box && awardsDrawn.sig.startsWith(`${awardsOpen}|`); // new data, not the button
  Object.assign(awardsDrawn, { box, sig });
  if (refreshed) keepUi(box, () => { box.innerHTML = html; });
  else box.innerHTML = html;
  if (refreshed) box.querySelectorAll('.award.extra').forEach(el => { el.style.animation = 'none'; }); // already on screen
  more.hidden = sorted.length <= AWARDS_SHOWN;
  more.innerHTML = `<button type="button" class="btn-link" id="awards-toggle" aria-expanded="${awardsOpen}" aria-controls="awards">${awardsOpen ? 'Ver menos premios' : `Ver los ${sorted.length} premios`}</button>`;
  $('#awards-toggle').addEventListener('click', () => {
    awardsOpen = !awardsOpen;
    renderAwards(store.view);
    const first = box.querySelector('.award.extra');
    if (awardsOpen && first) first.querySelector('a')?.focus({ preventScroll: true });
    else {
      // the list just got shorter: bring the button back into view instead of leaving the reader below it
      const t = $('#awards-toggle');
      keepInView(t);
      t?.focus({ preventScroll: true });
    }
  });
}

// Awards from single-game records and group totals (stats.js). A record whose field
// is missing from the data is simply not shown.
function newAwards(played, add) {
  if (!played.length) return;
  const game = x => `${champName(x.g.champion)} · ${x.g.kills}/${x.g.deaths}/${x.g.assists} · ${fmtDur(x.g.duration)} min · ${fmtDate.format(x.g.end)}`;
  const recs = Object.fromEntries(gameRecords(played).map(r => [r.id, r]));
  const award = (r, title, desc, value) => r && add(title, desc, r.p, value, game(r), matchHref(r.g.id));
  award(recs.damage, 'Picadora', 'Más daño a campeones en una partida', recs.damage && `${fmtInt.format(recs.damage.value)} de daño`);
  award(recs.gold, 'Bolsillos llenos', 'Más oro en una partida', recs.gold && `${fmtInt.format(recs.gold.value)} de oro`);
  if (recs.csm) {
    const r = recs.csm;
    add('Segadora', 'Mejor CS por minuto en una partida', r.p, `${dec(r.value)} CS/min`, `${r.g.cs} CS · ${game(r)}`, matchHref(r.g.id));
  }
  award(recs.longest, 'Maratón', 'La partida más larga', recs.longest && `${fmtDur(recs.longest.value)} min`);
  const day = busiestDay(played);
  if (day && day.games >= 2) add('Sin vida social', 'Más partidas en un mismo día', day.p, `${day.games} partidas`, `${dayLabel(day.at)} · ${day.wins}V ${day.losses}D`, historyHref({ jugador: day.p.key }), 'Ver sus partidas');
  const fav = groupChampion(played);
  if (fav && fav.games >= 2) {
    add('El favorito', 'Campeón más jugado del grupo', fav.by[0].p, champName(fav.champion),
      `${fav.games} partidas, ${pct(fav.wins / fav.games)} de victorias · ${fav.by.map(x => `${x.p.name} ${x.games}`).join(', ')}`,
      historyHref({ campeon: fav.champion }), 'Ver sus partidas', champLink(fav.champion));
  }
}

// Awards from stats.json (lane, vision, comebacks, tilt, score), once it has loaded. Each one
// needs a minimum of games, said on the card; ties go to the player with more games.
const TILT_MIN = 3; // games played right after a loss
export function statsAwards(stats, players) {
  if (!stats?.players) return [];
  const out = [];
  const rows = Object.entries(stats.players).map(([key, s]) => {
    const p = players.find(x => String(x.key || '').toLowerCase() === key);
    return p && s.global ? { p, g: s.global, t: s.trends || {} } : null;
  }).filter(Boolean);
  const elig = rows.filter(r => r.g.games >= MIN_GAMES);
  const pick = (arr, f) => arr.filter(r => f(r) != null)
    .reduce((b, r) => (b == null || f(r) > f(b) || (f(r) === f(b) && r.g.games > b.g.games) ? r : b), null);
  const tiedWith = (arr, f, w) => arr.filter(r => r !== w && f(r) === f(w)).map(r => r.p.name);
  const games = n => `${n} ${n === 1 ? 'partida' : 'partidas'}`;

  const lane = pick(elig, r => r.g.goldDiff15);
  if (lane) {
    const d = Math.round(lane.g.goldDiff15);
    out.push({ title: 'El rey de la línea', desc: `Mejor diferencia de oro con su rival al minuto 15, de media (mín. ${MIN_GAMES} partidas)`, p: lane.p,
      value: `${d > 0 ? '+' : d < 0 ? '−' : '±'}${fmtInt.format(Math.abs(d))} de oro`, extra: `Por delante al 15 en el ${pct(lane.g.laneAhead15 ?? 0)} de sus partidas` });
  }
  const blind = pick(elig, r => (r.g.vpm == null ? null : -r.g.vpm));
  if (blind) out.push({ title: 'El más ciego', desc: `Menos visión por minuto (mín. ${MIN_GAMES} partidas)`, p: blind.p,
    value: `${dec(blind.g.vpm, 2)} /min`, extra: `${dec(blind.g.wardsPlaced ?? 0)} wards y ${dec(blind.g.controlWards ?? 0)} de control por partida` });
  const back = pick(elig, r => r.g.comebacks || null);
  if (back) out.push({ title: 'El que más remonta', desc: `Más victorias yendo su equipo 1.000 de oro por detrás al minuto 15 (mín. ${MIN_GAMES} partidas)`, p: back.p,
    value: `${back.g.comebacks} ${back.g.comebacks === 1 ? 'remontada' : 'remontadas'}`, extra: `En ${games(back.g.games)}`,
    href: (back.t.comebacks || []).length ? matchHref(back.t.comebacks[back.t.comebacks.length - 1]) : '', link: 'Ver la última' });
  const tiltRows = rows.filter(r => (r.t.afterLoss?.[0] || 0) >= TILT_MIN);
  const tilt = pick(tiltRows, r => -r.t.afterLoss[1] / r.t.afterLoss[0]);
  if (tilt) {
    const [n, w] = tilt.t.afterLoss;
    out.push({ title: 'El más tilteado', desc: `Peor winrate en la partida siguiente a una derrota (mín. ${TILT_MIN} partidas tras perder)`, p: tilt.p,
      value: `${pct(w / n)} tras perder`, extra: `${w}V ${n - w}D justo después de una derrota` });
  }
  const best = pick(elig, r => r.g.score);
  if (best) {
    const tied = tiedWith(elig, r => r.g.score, best);
    out.push({ title: 'Mejor nota media', desc: `Nota de partida de 0 a 10, de media (mín. ${MIN_GAMES} partidas)`, p: best.p,
      value: dec(best.g.score), extra: `${games(best.g.games)} · MVP ${best.g.mvp} · ACE ${best.g.ace}${tied.length ? ` · empata con ${tied.join(', ')} (gana quien tiene más partidas)` : ''}`,
      href: '#/nota', link: 'Cómo se calcula' });
  }
  return out;
}

/* ---------- cara a cara ---------- */
function renderH2H(v) {
  const pairs = headToHead(v.players);
  const block = $('#h2h-block');
  block.hidden = !pairs.length;
  if (!pairs.length) return;
  paint($('#h2h'), pairs.map(r => {
    const rows = [];
    if (r.vs.games) {
      rows.push(`<div class="h2h-row"><span class="sub-h">En contra</span><span class="h2h-score"><b class="${r.vs.aWins > r.vs.bWins ? 'up' : ''}">${r.vs.aWins}</b>–<b class="${r.vs.bWins > r.vs.aWins ? 'up' : ''}">${r.vs.bWins}</b></span><small>${r.vs.games} ${r.vs.games === 1 ? 'partida' : 'partidas'}</small></div>`);
    }
    if (r.with.games) {
      rows.push(`<div class="h2h-row"><span class="sub-h">Juntos</span><span class="h2h-score">${r.with.wins}V ${r.with.games - r.with.wins}D</span><small>${pct(r.with.wins / r.with.games)} de victorias</small></div>`);
    }
    const m = r.matches[0];
    const res = m.same ? esc(m.aWin ? 'Victoria juntos' : 'Derrota juntos') : `Gana ${playerLink(m.aWin ? r.a : r.b)}`;
    const last = `<p class="award-extra">Última: ${champLink(m.aChamp, r.a.key)} ${m.same ? 'con' : 'contra'} ${champLink(m.bChamp, r.b.key)} · ${esc(fmtDate.format(m.end))} · ${res}</p>`;
    return `<article class="award h2h-card">
      <div class="h2h-who"><span class="award-win">${playerLink(r.a, avatar(r.a, 'sm'), 'av-link')}${playerLink(r.a, null, 'award-who')}</span><span class="muted">y</span><span class="award-win">${playerLink(r.b, avatar(r.b, 'sm'), 'av-link')}${playerLink(r.b, null, 'award-who')}</span></div>
      ${rows.join('')}${last}<a class="award-link" href="${esc(matchHref(m.id))}">Ver la última partida</a>
    </article>`;
  }).join(''));
}

// A «see more / see less» button that just shortened its list: if it went off screen, bring it back.
function keepInView(el) {
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.top < 0 || r.bottom > innerHeight) el.scrollIntoView({ block: 'center' });
}

/* ---------- el parte ---------- */
const NEWS_SHOWN = 6;
let newsOpen = false;
function renderNews(v) {
  const list = $('#news');
  if (!list) return;
  const all = headlines(v, statsData?.rows || null, Date.now(), DEMO ? store.demoShift : 0, clipsData);
  const closes = Date.parse(pickemCfg?.closesAt);
  if (Number.isFinite(closes) && Date.now() < closes) {
    const left = closes - Date.now(), d = Math.floor(left / 864e5), h = Math.floor((left % 864e5) / 36e5);
    all.push({ kind: 'pickem', emoji: '🎲', html: `El pickem cierra en <b>${d ? `${d} ${d === 1 ? 'día' : 'días'} y ` : ''}${h} h</b>: apuesta quién se come el castigo y júgatela con el comodín.`, href: '#/pickem', weight: d < 1 ? 69 : 47 });
    all.sort((a, b) => b.weight - a.weight);
  }
  // At most two headlines of the same kind (face to face, multikills), so the list stays varied.
  const seen = new Map();
  const items = all.filter(h => { const n = (seen.get(h.kind) || 0) + 1; seen.set(h.kind, n); return n <= 2; });
  if (!items.length) {
    paint(list, '<li class="news-empty"><p class="empty">Nada nuevo en las últimas 24 horas. Alguien tendrá que jugar.</p></li>');
    $('#news-more').hidden = true;
    return;
  }
  const shown = newsOpen ? items : items.slice(0, NEWS_SHOWN);
  paint(list, shown.map((h, i) => `<li class="news-item${i === 0 ? ' lead' : ''}"><a href="${esc(h.href)}"><span class="news-emoji" aria-hidden="true">${h.emoji}</span><span>${h.html}</span></a></li>`).join(''));
  const more = $('#news-more');
  more.hidden = items.length <= NEWS_SHOWN;
  paint(more, `<button type="button" class="btn-link" id="news-toggle" aria-expanded="${newsOpen}" aria-controls="news">${newsOpen ? 'Ver menos titulares' : `Ver los ${items.length} titulares`}</button>`);
  more.querySelector('#news-toggle').onclick = () => {
    newsOpen = !newsOpen;
    renderNews(store.view || v);
    // the button is drawn again: keep the focus on it, and after closing bring it back into view
    const t = $('#news-toggle');
    if (!newsOpen) keepInView(t);
    t?.focus({ preventScroll: true });
  };
}

/* ---------- fichas: accesos rápidos ---------- */
// One tile per player with their rank and LP; `current` marks the open player page.
export function rosterHtml(v, current = '', compact = false) {
  return `<ul class="roster${compact ? ' compact' : ''}">${v.order.map(p => {
    const r = p.rank;
    const on = String(p.key || '').toLowerCase() === current;
    const rank = r ? `<span class="roster-rank ${tierClass(r.tier)}"><i aria-hidden="true"></i>${esc(compact ? (TIER_SHORT[r.tier] || TIER_ES[r.tier]) : rankName(r))}${compact ? '' : ` · ${r.lp} LP`}</span>` : '<span class="roster-rank muted">Sin clasificar</span>';
    return `<li><a class="roster-item${on ? ' on' : ''}" href="${playerHref(p)}" style="--c:${p.color}"${on ? ' aria-current="page"' : ''}>
      ${avatar(p, compact ? '' : 'lg')}${p.live ? '<span class="live-dot on" title="Jugando ahora"></span>' : ''}
      <span class="roster-name">${p.pos ? `<small>${p.pos}.</small> ` : ''}${esc(p.name)}</span>${rank}
    </a></li>`;
  }).join('')}</ul>`;
}

/* ---------- ficha completa (state.json) ---------- */
// Pablo's player card, shown on #/jugador/<clave> until the match files exist.
function rolesHtml(p) {
  if (!p.games.length) return '';
  const rows = roleStats(p.games.map(g => (POS_ES[g.position] ? g : { ...g, position: '' })));
  return `<div><p class="sub-h">Roles</p><div class="roles">${rows.map(r =>
    `<div class="role" title="${esc(`${POS_ES[r.position] || 'Otro'}: ${r.games} partidas, ${r.wins}V ${r.games - r.wins}D, KDA ${dec(r.kda, 2)}${r.gpm != null ? `, ${Math.round(r.gpm)} oro/min` : ''}`)}"><span>${roleLink(r.position, p.key)}</span><i><span style="width:${(r.games / p.games.length) * 100}%;--c:${p.color}"></span></i><em>${r.games}</em><em>${pct(r.wr)}</em><em>${dec(r.kda)} KDA</em></div>`).join('')}</div></div>`;
}

export function playerCard(p) {
  const r = p.rank;
  const season = r ? `Temporada: ${r.wins}V ${r.losses}D (${pct(r.wins / Math.max(1, r.wins + r.losses))})` : '';
  const stats = [
    ['Partidas', p.games.length],
    ['Winrate', p.wr != null ? pct(p.wr) : '—'],
    ['KDA', p.kda != null ? dec(p.kda, 2) : '—'],
    ['CS/min', p.csm != null ? dec(p.csm) : '—'],
    ['Visión/min', p.vpm != null ? dec(p.vpm, 2) : '—'],
    ['Daño/min', p.dpm != null ? Math.round(p.dpm) : '—'],
  ];
  const gpm = perMinute(p.games, 'gold');
  if (gpm != null) stats.push(['Oro/min', Math.round(gpm)]);
  const pentas = pentaCount(p.games);
  if (pentas != null) stats.push(['Pentas', pentas]);
  const today = store.view ? lpSince(p, madridMidnight(Date.now()), store.view.start) : null;
  if (today) stats.push(['LP hoy', `${today.est ? '≈' : ''}${sign(today.lp)}`]);
  const champs = champStats(p.games).slice(0, 4).map(c =>
    `<div class="champ-row">${champImg(c.champion, '')}<b>${champLink(c.champion, p.key)}</b><span>${c.games} p.</span><span>${pct(c.wins / c.games)}</span><span>${dec((c.k + c.a) / Math.max(1, c.d))} KDA</span></div>`).join('');
  return `<article class="pcard">
    <div class="pcard-rank">${r ? `<span class="tier-badge ${tierClass(r.tier)}">${esc(rankName(r))}</span><span>${r.lp} LP</span>` : '<span>Sin clasificar</span>'}${season ? `<span>${esc(season)}</span>` : ''}</div>
    ${p.error ? `<p class="err">${esc(p.error)}</p>` : ''}
    <div class="stats">${stats.map(([k, val]) => `<div class="stat"><span>${k}</span><b>${esc(val)}</b></div>`).join('')}</div>
    ${champs ? `<div><p class="sub-h">Campeones</p><div class="champ-rows">${champs}</div></div>` : ''}
    ${rolesHtml(p)}
  </article>`;
}

/* ---------- page ---------- */
function update(root) {
  const v = store.view;
  // only the climb shows while there is nothing to show (loading, error, no players): no empty headings
  const blocks = root.querySelectorAll('.block:not(#live-games)');
  if (!v) {
    blocks.forEach((el, i) => { if (i > 0) el.hidden = true; });
    if (store.error) {
      paint($('#race'), `<p class="empty">No se pudo leer data/${dataFile()}.json (${esc(store.error.message)}). Si abres el archivo directamente desde el disco, sirve la carpeta docs con un servidor local.</p>`);
    }
    return;
  }
  const empty = !v.players.length;
  blocks.forEach((el, i) => { if (i > 0) el.hidden = empty; });
  if (empty) {
    paint($('#race'), '<p class="empty">Aún no hay datos. Añade los Riot ID en <code>config.json</code> y espera a la primera actualización (cada 20 minutos, o cada pocos si alguien juega) o lánzala a mano desde la pestaña Actions de GitHub. <a href="?demo">Ver cómo queda con datos de ejemplo</a></p>');
    return;
  }
  loadStats().then(s => {
    if (s === statsData) return;
    statsData = s;
    if (store.view && document.getElementById('awards')) { renderAwards(store.view); renderNews(store.view); renderLabels(store.view); }
  }).catch(() => { /* the awards that need stats.json are left out */ });
  loadJson('pickem').then(c => { if (c === pickemCfg) return; pickemCfg = c; if (document.getElementById('news')) renderNews(store.view); }).catch(() => {});
  fetchClips().then(c => { if (JSON.stringify(c) !== JSON.stringify(clipsData)) { clipsData = c; if (document.getElementById('news')) renderNews(store.view); } }).catch(() => {});
  renderLiveGames(v);
  renderRace(v);
  renderChart(v);
  renderAwards(v);
  renderH2H(v);
  renderNews(v);
  renderLabels(v);
}

/* ---------- partidas en directo: one card per game, to its analysis ---------- */
let liveGamesHtml = '';
function renderLiveGames(v) {
  const box = document.getElementById('live-games');
  if (!box) return;
  const html = liveGames(v);
  box.hidden = !html;
  if (html !== liveGamesHtml || !box.innerHTML) { liveGamesHtml = html; box.innerHTML = html; }
}

/* ---------- las etiquetas (from Comparar): every label each one holds ---------- */
function renderLabels(v) {
  const block = document.getElementById('hl-block'), box = document.getElementById('hl');
  if (!block || !box) return;
  const got = statsData ? assignLabels(labelPlayers(statsData)) : [];
  block.hidden = !got.length;
  if (!got.length) return;
  paint(box, v.order.map(p => {
    const k = String(p.key || '').toLowerCase();
    const mine = got.filter(g => g.key === k);
    if (!mine.length) return '';
    return `<div class="hl-row" style="--c:${p.color}">${playerLink(p, `${avatar(p)}<b>${esc(p.name)}</b>`, 'hl-who')}
      <ul>${mine.map(g => `<li><a href="#/comparar?etiqueta=${esc(g.label.id)}" title="${esc(g.label.why(g.value))}"><span aria-hidden="true">${g.label.emoji}</span> ${esc(g.label.name)}</a></li>`).join('')}</ul></div>`;
  }).join('') + '<p class="more"><a class="btn-link" href="#/comparar">Ver todas las etiquetas y la clasificación de cada una</a></p>');
}

export const homePage = {
  mount(root) {
    root.innerHTML = SKELETON;
    liveGamesHtml = '';
    update(root);
    const chart = $('#chart');
    resizeObs = new ResizeObserver(() => {
      const w = Math.floor(chart.clientWidth);
      if (store.view && store.view.players.length && Math.abs(w - chartWidth) > 4) renderChart(store.view);
    });
    resizeObs.observe(chart);
  },
  update,
  unmount() {
    if (resizeObs) resizeObs.disconnect();
    resizeObs = null;
  },
};
