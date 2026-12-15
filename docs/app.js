// Entry point: the parts shared by every page (header, countdown, banner, footer),
// data loading and the hash router. Each page lives in its own module under js/.
import { $, esc, fmtDate, fmtDateTime, ago, store, subscribe, load, recompute, DEMO } from './js/shared.js';
import { startRouter, refresh } from './js/router.js';
import { initTheme } from './js/theme.js';
import { checkBuild } from './js/build-check.js';
import './js/motion.js';

/* ---------- cabecera ---------- */
function renderHeader(v) {
  const ch = v.challenge;
  const name = ch.name || 'SoloQ Challenge';
  $('#title').textContent = name;
  const n = v.players.length;
  $('#subtitle').textContent = Number.isFinite(v.start) && Number.isFinite(v.end)
    ? `${ch.server || ''} · ${fmtDate.format(v.start)} → ${fmtDate.format(v.end)} · ${n} ${n === 1 ? 'jugador' : 'jugadores'}`
    : 'Reto sin configurar';
  renderClock(v);
}

function renderClock(v) {
  const clock = $('#clock'), tl = $('#timeline');
  if (!Number.isFinite(v.start) || !Number.isFinite(v.end)) { clock.innerHTML = ''; tl.innerHTML = ''; return; }
  const now = Date.now();
  let label = null, left = 0;
  if (now < v.start) { label = 'Empieza en'; left = v.start - now; }
  else if (now < v.end) { label = 'Quedan'; left = v.end - now; }
  if (label) {
    const s = Math.floor(left / 1000);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    clock.innerHTML = `<div class="clock-label">${label}</div>
      <div class="clock-digits"><span>${d}<small>d</small></span><span>${String(h).padStart(2, '0')}<small>h</small></span><span>${String(m).padStart(2, '0')}<small>min</small></span></div>`;
  } else {
    const winner = v.order.find(p => p.current != null);
    clock.innerHTML = `<div class="clock-label">Reto terminado</div><div class="clock-winner">${winner ? 'Gana ' + esc(winner.name) : 'Sin ganador'}</div>`;
  }
  const total = v.end - v.start;
  const done = Math.min(Math.max(now - v.start, 0), total);
  const days = Math.max(1, Math.round(total / 864e5));
  const day = Math.min(days, Math.floor((now - v.start) / 864e5) + 1);
  const dayTxt = now < v.start ? `Empieza el <b>${esc(fmtDateTime.format(v.start))}</b>`
    : now >= v.end ? `${days} días de reto` : `Día <b>${day}</b> de ${days}`;
  const p = total > 0 ? done / total * 100 : 0;
  tl.innerHTML = `<div class="tl-bar" role="progressbar" aria-label="Tiempo transcurrido del reto" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(p)}"><div class="tl-fill" style="width:${p.toFixed(2)}%"></div></div>
    <div class="tl-labels"><span>${dayTxt}</span><span>Fin: <b>${esc(fmtDateTime.format(v.end))}</b></span></div>`;
}

function renderBanner(st, v) {
  const b = $('#banner');
  const meta = st.meta || {};
  const parts = [];
  let cls = 'info';
  if (DEMO) parts.push('<p><b>Modo demo.</b> Jugadores y partidas inventados para ver cómo queda la web. <a href="./">Ver los datos reales</a></p>');
  if (meta.status === 'key_error' || meta.status === 'no_key') {
    cls = 'warn';
    parts.push(`<p><b>Los datos están parados.</b> ${esc(meta.message || 'La API key de Riot no funciona.')}</p>`);
  }
  const errs = v.players.filter(p => p.error);
  if (errs.length) {
    cls = 'warn';
    parts.push(`<p>No se pudo actualizar a ${errs.length === 1 ? 'un jugador' : errs.length + ' jugadores'}:</p>
      <ul>${errs.map(p => `<li><b>${esc(p.name)}</b>: ${esc(p.error)}</li>`).join('')}</ul>`);
  }
  b.className = 'banner ' + cls;
  b.innerHTML = parts.join('');
  b.hidden = !parts.length;
}

/* ---------- pie ---------- */
function renderFoot(st, v) {
  const meta = st.meta || {};
  const t = Date.parse(meta.updatedAt);
  $('#foot-meta').textContent = !v.players.length ? ''
    : DEMO ? 'Datos de ejemplo.'
      : Number.isFinite(t) ? `Última novedad ${ago(t)} (${fmtDateTime.format(t)}). Los datos se comprueban cada pocos minutos mientras alguien juega soloQ y cada 20 si no.` : '';
}

function renderChrome() {
  if (!store.view) {
    if (store.error) $('#subtitle').textContent = 'No se pudieron cargar los datos';
    return;
  }
  renderHeader(store.view);
  renderBanner(store.state, store.view);
  renderFoot(store.state, store.view);
}

/* ---------- boot ---------- */
initTheme();
subscribe(() => { renderChrome(); refresh(); });
startRouter($('#main'));
setInterval(recompute, 60 * 1000);

// New data and new code: asked for every minute (a 304 with no body when nothing changed, fresh.js),
// sooner after a failure, and at once when the page comes back: a background tab or a locked phone
// runs its timers late or not at all.
const CHECK_MS = 60e3;
const RETRY_MS = [5e3, 15e3, 30e3];
const WAKE_GAP_MS = 5e3; // coming back fires several of the events below
let turn = 0, timer = 0, lastCheck = 0, failures = 0;
async function check(first = false) {
  const mine = ++turn; // a newer check replaces one that is still waiting for its answer
  clearTimeout(timer);
  lastCheck = Date.now();
  let ok = false;
  try { ok = await load(first); } catch (e) { console.error(e); }
  if (mine !== turn) return;
  failures = ok ? 0 : failures + 1;
  if (DEMO) return;
  timer = setTimeout(check, ok ? CHECK_MS : RETRY_MS[failures - 1] || CHECK_MS);
  if (ok) checkBuild();
}
const wake = () => { if (!DEMO && !document.hidden && Date.now() - lastCheck > WAKE_GAP_MS) check(); };
document.addEventListener('visibilitychange', wake);
for (const ev of ['pageshow', 'focus', 'online']) window.addEventListener(ev, wake);
check(true);
