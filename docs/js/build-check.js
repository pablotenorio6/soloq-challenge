// New code for a page that is already open. Every check reads build.txt (the fingerprint of the
// published code); when it is not the one running here, the page loads itself again as soon as it does
// not get in the way (canReload in keep.js), or when the visitor moves to another page of the site.
import { BUILD } from './build.js';
import { request, importsOf } from './fresh.js';
import { canReload } from './keep.js';

const TRIED = 'soloq-build';      // builds this tab has already run or loaded again for, and when
const QUIET = 'soloq-quiet';      // the page being loaded comes from one of these reloads
const RETRY_MS = 30 * 60e3;       // the same build is not tried twice within this time

// This page was loaded by itself: no entry animations (motion.js).
export const reloaded = (() => {
  try {
    const was = sessionStorage.getItem(QUIET) === '1';
    sessionStorage.removeItem(QUIET);
    return was;
  } catch { return false; }
})();

let ready = null; // the published build, once its files are in the browser cache

const tried = () => JSON.parse(sessionStorage.getItem(TRIED) || '{}');
function alreadyTried(build) {
  try {
    return Date.now() - (tried()[build] || 0) < RETRY_MS;
  } catch { return true; } // without storage a loop could not be noticed: never reload
}

// The scripts and styles are cached for 10 min and a reload would take the old ones from there: bring
// every one again first, from the ones index.html names and through their imports. Only with all of
// them, build.js naming the new build and all from the same deployment (Pages dates every file with
// it; while one is going out, its servers may mix two) is it ready: never half old and half new.
async function download(build) {
  const seen = new Set(), dates = new Set();
  let named = false;
  const bring = async url => {
    if (seen.has(url)) return;
    seen.add(url);
    const r = await request(url, { cache: 'reload' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    dates.add(r.modified);
    if (url.endsWith('/js/build.js')) named = r.body.includes(build);
    if (url.endsWith('.js')) await Promise.all(importsOf(r.body).map(path => bring(new URL(path, url).href)));
  };
  const page = await request(location.pathname, { cache: 'reload' });
  if (!page.ok) throw new Error(`HTTP ${page.status}`);
  const doc = new DOMParser().parseFromString(page.body, 'text/html');
  const files = [...doc.querySelectorAll('script[src], link[rel="stylesheet"][href]')]
    .map(el => new URL(el.getAttribute('src') || el.getAttribute('href'), location.href)).filter(u => u.origin === location.origin);
  await Promise.all(files.map(u => bring(u.href)));
  return named && dates.size === 1;
}

function reload(quiet) {
  try {
    // the one being left too: during a deployment the servers may still answer with it for a moment
    sessionStorage.setItem(TRIED, JSON.stringify({ ...tried(), [BUILD]: Date.now(), [ready]: Date.now() }));
    if (quiet) sessionStorage.setItem(QUIET, '1');
  } catch { return; }
  location.reload();
}
const reloadIfFree = () => { if (ready && canReload()) reload(true); };

export async function checkBuild() {
  if (!BUILD) return;
  try {
    const r = await request(`build.txt?t=${Date.now()}`);
    const build = r.ok ? r.body.trim() : '';
    if (!/^[0-9a-f]{16}$/.test(build)) return;
    if (build === BUILD || alreadyTried(build)) { ready = null; return; }
    if (ready !== build) ready = (await download(build)) ? build : null;
  } catch { return; } // the next check tries again
  reloadIfFree();
}

document.addEventListener('visibilitychange', () => { if (document.hidden) reloadIfFree(); });
// going to another page of the site: nothing on screen to lose (and its entry plays as usual)
window.addEventListener('hashchange', () => { if (ready) reload(false); });
