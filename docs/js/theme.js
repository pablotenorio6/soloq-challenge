// Light/dark toggle. Without a choice the page follows the system (prefers-color-scheme);
// a click stores the choice and sets data-theme on <html>. The inline script in index.html
// applies the stored choice before the first paint so there is no flash.
const KEY = 'soloq-theme';
const root = document.documentElement;
const SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="currentColor"/><g stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></g></svg>';
const MOON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" fill="currentColor"/></svg>';
const system = matchMedia('(prefers-color-scheme: light)');

const current = () => root.dataset.theme || (system.matches ? 'light' : 'dark');

function paint(btn) {
  const dark = current() === 'dark';
  btn.innerHTML = dark ? SUN : MOON;
  btn.setAttribute('aria-label', dark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro');
  btn.title = btn.getAttribute('aria-label');
}

export function initTheme() {
  const btn = document.getElementById('theme-toggle');
  if (!btn) return;
  paint(btn);
  btn.addEventListener('click', () => {
    const next = current() === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem(KEY, next); } catch { /* private mode: the choice lasts this visit */ }
    paint(btn);
  });
  // Safari < 14 only has the old addListener on MediaQueryList: without it this call threw and took the page down.
  const repaint = () => paint(btn);
  if (system.addEventListener) system.addEventListener('change', repaint);
  else system.addListener?.(repaint);
}
