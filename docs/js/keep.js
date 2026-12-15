// What the visitor is doing and has open, so that a refresh never takes it away.

/* ---------- activity ---------- */
let lastInput = 0;   // last time the visitor did anything
let touched = false; // they changed something on this page that its link may not keep (a sort, «Ver más»)
for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'touchmove', 'input', 'change']) {
  window.addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true, capture: true });
}
for (const ev of ['click', 'input', 'change']) {
  document.addEventListener(ev, e => {
    if (e.target.closest?.('#main') && !e.target.closest('a[href]')) touched = true;
  }, true);
}
window.addEventListener('hashchange', () => { touched = false; });
export const idleMs = () => Date.now() - lastInput;

const FIELD = 'select, input, textarea';
// Is the visitor on a field (a drop-down may be open)? Drawing over it would close it.
export const onField = root => root.contains(document.activeElement) && document.activeElement.matches(FIELD) && idleMs() < 60e3;

// May the whole page be loaded again right now? (build-check.js)
export function canReload() {
  const main = document.getElementById('main');
  // never: a replay or a clip on screen, the pickem form, something unfolded, selected text
  if (main.querySelector('.rp, .clip-media.playing, #pk-form, details[open]:not(#fbox), [aria-expanded="true"]')) return false;
  if (!getSelection()?.isCollapsed) return false;
  if ((touched || document.activeElement?.matches(FIELD)) && idleMs() < 10 * 60e3) return false;
  return document.hidden || idleMs() > 60e3;
}

/* ---------- redraw in place ---------- */
// The same element before and after a redraw: the id, or what it says about itself plus its position
// among the ones that say the same.
function signature(el) {
  if (el.id) return `#${el.id}`;
  const data = Object.entries(el.dataset).filter(([k]) => !/^a[A-Z]/.test(k)).map(x => x.join('=')).join('&'); // data-a-*: motion.js
  return `${el.tagName}|${el.getAttribute('href') || ''}|${data}`;
}
const detailsKey = d => `${d.id}|${d.className}|${d.closest('article')?.querySelector('h3')?.textContent.trim() || ''}|${d.querySelector('summary b')?.textContent || ''}`;
const scrollers = root => [...root.querySelectorAll('.table-scroll, [role="tablist"], .roster, .live-cards, .lg-nav')];

// Runs draw() (which replaces content inside root) and puts back the page scroll, the sideways scroll
// of tables and tabs, what was folded or unfolded and the keyboard focus.
export function keepUi(root, draw) {
  const y = window.scrollY;
  const open = new Map([...root.querySelectorAll('details')].map(d => [detailsKey(d), d.open]));
  const left = scrollers(root).map(el => el.scrollLeft);
  const a = document.activeElement;
  let focus = null;
  if (a && a !== root && root.contains(a)) {
    const sig = signature(a);
    focus = { tag: a.tagName, sig, i: [...root.querySelectorAll(a.tagName)].filter(x => signature(x) === sig).indexOf(a) };
  }
  draw();
  root.querySelectorAll('details').forEach(d => { const was = open.get(detailsKey(d)); if (was != null && d.open !== was) d.open = was; });
  const now = scrollers(root);
  if (now.length === left.length) now.forEach((el, i) => { if (left[i] && el.scrollLeft !== left[i]) el.scrollLeft = left[i]; });
  if (focus && !root.contains(document.activeElement)) {
    const same = [...root.querySelectorAll(focus.tag)].filter(x => signature(x) === focus.sig);
    (same[focus.i] || same[0])?.focus({ preventScroll: true });
  }
  if (window.scrollY !== y) window.scrollTo(0, y);
}
