// Hash router: #/, #/partidas, #/partida/<id>, #/directo/<gameId>, #/jugador/<clave>, #/comparar, #/clips, #/pickem, #/normas, #/nota.
// Each page is { title?, mount(root, params), update(root, params), unmount?() }.
import { store, DEMO } from './shared.js';
import { homePage } from './home.js';
import { playerPage } from './player.js';
import { scoreHelpPage } from './score-help.js';
import { rulesPage } from './rules.js';
import { pickemPage } from './pickem.js';
import { matchesPage } from './matches.js';
import { matchPage } from './match.js';
import { comparePage } from './compare.js';
import { clipsPage } from './clips.js';
import { liveGamePage } from './live-game.js';

const notFound = {
  title: 'Página no encontrada',
  mount(root) {
    root.innerHTML = `<section class="block"><div class="block-head"><h2>Página no encontrada</h2></div>
      <p class="empty">Esta dirección no existe en la web del reto. <a href="#/">Volver a la portada</a></p></section>`;
  },
  update() {},
};

const ROUTES = [
  { name: 'home', nav: 'home', re: /^\/?$/, page: homePage },
  { name: 'partidas', nav: 'partidas', re: /^\/partidas\/?$/, page: matchesPage },
  { name: 'partida', nav: 'partidas', re: /^\/partida\/([^/]+)\/?$/, keys: ['id'], page: matchPage },
  { name: 'directo', nav: null, re: /^\/directo\/([^/]+)\/?$/, keys: ['id'], page: liveGamePage },
  { name: 'jugador', nav: null, re: /^\/jugador\/([^/]+)\/?$/, keys: ['key'], page: playerPage },
  { name: 'comparar', nav: 'comparar', re: /^\/comparar\/?$/, page: comparePage },
  { name: 'clips', nav: 'clips', re: /^\/clips\/?$/, page: clipsPage },
  { name: 'pickem', nav: 'pickem', re: /^\/pickem\/?$/, page: pickemPage },
  { name: 'normas', nav: 'normas', re: /^\/normas\/?$/, page: rulesPage },
  { name: 'nota', nav: null, re: /^\/nota\/?$/, page: scoreHelpPage },
];

function resolve() {
  const [raw, rawQuery = ''] = location.hash.replace(/^#/, '').split('?');
  let path;
  try { path = decodeURIComponent(raw); } catch { path = raw; } // malformed %-escapes in a hand-typed URL
  for (const r of ROUTES) {
    const m = path.match(r.re);
    if (m) {
      // query after the path (#/partidas?jugador=…): filters and tabs that can be shared as a link
      const params = { query: new URLSearchParams(rawQuery) };
      (r.keys || []).forEach((k, i) => { params[k] = m[i + 1]; });
      return { route: r, params };
    }
  }
  return { route: { name: 'notfound', nav: null, page: notFound }, params: {} };
}

let current = null;
let root = null;

function setTitle() {
  const base = store.view?.challenge?.name || 'SoloQ Challenge';
  const page = current?.route.page;
  const name = page?.title && current.route.name !== 'jugador' ? `${page.title} · ${base}` : base;
  const player = current?.route.name === 'jugador'
    ? store.view?.players.find(p => String(p.key || '').toLowerCase() === String(current.params.key || '').toLowerCase())
    : null;
  const full = player ? `${player.name} · ${base}` : name;
  document.title = DEMO ? `${full} (demo)` : full;
}

function markNav(nav) {
  document.querySelectorAll('[data-nav]').forEach(a => {
    if (a.dataset.nav === nav) {
      a.setAttribute('aria-current', 'page');
      // On a narrow screen the tab strip scrolls sideways: keep the current tab in view.
      a.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    } else a.removeAttribute('aria-current');
  });
}

/* ---------- scroll memory ---------- */
// Every history entry gets an id in history.state; its scroll position is kept in sessionStorage.
// A new page starts at the top; going back or forward (or reloading) returns to where it was,
// waiting for content that loads late (stats.json, a match) for a few seconds at most.
const SCROLL_KEY = 'soloq-scroll';
let positions = {};
try { positions = JSON.parse(sessionStorage.getItem(SCROLL_KEY) || '{}') || {}; } catch { positions = {}; }
let entry = null; // id of the entry on screen
let restoring = null; // { y, until, raf } while a back/forward position is being restored

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
function persist() {
  const ids = Object.keys(positions);
  if (ids.length > 200) ids.slice(0, ids.length - 200).forEach(id => { delete positions[id]; });
  try { sessionStorage.setItem(SCROLL_KEY, JSON.stringify(positions)); } catch { /* private mode */ }
}
function remember() {
  if (entry && !restoring) positions[entry] = Math.round(window.scrollY);
}
function stopRestoring() {
  if (restoring) cancelAnimationFrame(restoring.raf);
  restoring = null;
}
function restore(y) {
  stopRestoring();
  const job = { y, until: performance.now() + 4000, raf: 0 };
  restoring = job;
  const step = () => {
    if (restoring !== job) return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo(0, Math.min(y, Math.max(0, max)));
    if (max >= y - 1 || performance.now() > job.until) { restoring = null; remember(); return; }
    job.raf = requestAnimationFrame(step);
  };
  step();
}

function go() {
  remember(); // the page being left keeps the position it had
  stopRestoring();
  const next = resolve();
  if (current?.route.page.unmount) current.route.page.unmount();
  current = next;
  let id = history.state?.nav;
  const back = id && positions[id] != null;
  if (!id) {
    id = newId();
    history.replaceState({ ...(history.state || {}), nav: id }, '');
  }
  entry = id;
  root.dataset.route = next.route.name;
  markNav(next.route.nav);
  next.route.page.mount(root, next.params);
  setTitle();
  root.classList.remove('enter');
  void root.offsetWidth; // restart the short fade-in
  root.classList.add('enter');
  if (back) restore(positions[id]);
  else window.scrollTo(0, 0);
  root.focus({ preventScroll: true });
}

// Repaints the current page with fresh data (called after every load or recompute).
export function refresh() {
  if (!current) return;
  current.route.page.update(root, current.params);
  setTitle();
}

export function startRouter(el) {
  root = el;
  // A page whose title depends on data it loads itself (a match, a live game) asks for a new title when it has it.
  document.addEventListener('soloq:title', setTitle);
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  let pending = 0;
  window.addEventListener('scroll', () => {
    if (pending) return;
    pending = setTimeout(() => { pending = 0; remember(); }, 120);
  }, { passive: true });
  // the user takes over: stop pulling the page to the remembered position
  for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown']) window.addEventListener(ev, stopRestoring, { passive: true });
  window.addEventListener('pagehide', () => { remember(); persist(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { remember(); persist(); } });
  window.addEventListener('hashchange', () => { go(); persist(); });
  go();
}
