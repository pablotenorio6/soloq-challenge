// Clips page (#/clips, #/clips?jugador=<clave>): clips of the six uploaded to Medal, YouTube,
// Twitch, TikTok or Streamable and sent through a Google Form (state.json → challenge.clipsForm).
// The collector turns the form answers into data/clips.json (scripts/soloq/clips.py); the page
// only asks for it when state.json → meta.clips > 0, so there is no 404 before the first clip.
// Each card plays its clip in place on demand (the iframe is created on «Ver clip»), so a long
// list does not load dozens of players.
import { esc, store, DEMO, loadJson, playerLink, loadingHtml } from './shared.js';
import { keepUi } from './keep.js';

const ROUTE = 'clips';
const fmtWhen = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
const PLATFORM_ES = { youtube: 'YouTube', medal: 'Medal', twitch: 'Twitch', tiktok: 'TikTok', streamable: 'Streamable' };

/* ---------- embed URL (pure) ---------- */
// The player URL for a clip link, or null when the link cannot be embedded (then the card links out).
export function embedUrl(link, host = location.hostname) {
  let u;
  try { u = new URL(link); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.replace(/^www\.|^m\./, '');
  const seg = u.pathname.split('/').filter(Boolean);
  const ok = id => /^[A-Za-z0-9_-]{3,120}$/.test(id || '');
  if (h === 'youtu.be' && ok(seg[0])) return `https://www.youtube-nocookie.com/embed/${seg[0]}`;
  if (h === 'youtube.com') {
    const id = u.searchParams.get('v') || (['shorts', 'embed', 'live'].includes(seg[0]) ? seg[1] : null);
    return ok(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
  }
  if (h === 'clips.twitch.tv' && ok(seg[0])) return `https://clips.twitch.tv/embed?clip=${seg[0]}&parent=${encodeURIComponent(host)}&autoplay=false`;
  if (h === 'twitch.tv' && seg[1] === 'clip' && ok(seg[2])) return `https://clips.twitch.tv/embed?clip=${seg[2]}&parent=${encodeURIComponent(host)}&autoplay=false`;
  if (h === 'streamable.com' && ok(seg[0]) && seg[0] !== 'e') return `https://streamable.com/e/${seg[0]}`;
  if (h === 'tiktok.com') {
    const i = seg.indexOf('video');
    return i >= 0 && /^\d{5,25}$/.test(seg[i + 1] || '') ? `https://www.tiktok.com/embed/v2/${seg[i + 1]}` : null;
  }
  if (h === 'medal.tv') {
    const i = seg.indexOf('clip');
    return i >= 0 && ok(seg[i + 1]) ? `https://medal.tv/clip/${seg.slice(i + 1, i + 3).filter(ok).join('/')}?autoplay=0&muted=0` : null;
  }
  return null;
}

/* ---------- data ---------- */
const st = { clips: null, error: null, drawn: '' };
const mounted = root => root.dataset.route === ROUTE;

// null while state.json has not arrived: how many clips there are is not known yet (not «none»).
export async function fetchClips() {
  if (DEMO) return (await loadJson('demo-clips')).clips || [];
  if (!store.state) {
    if (store.error) throw store.error;
    return null;
  }
  if (!(Number(store.state.meta?.clips) > 0)) return [];
  return (await loadJson('clips')).clips || [];
}

function viewOf(key) {
  return store.view?.players.find(p => String(p.key || '').toLowerCase() === String(key || '').toLowerCase()) || null;
}

/* ---------- views ---------- */
function formButton() {
  if (!store.state && !DEMO) return ''; // state.json (where the form link lives) still loading
  const url = store.state?.challenge?.clipsForm || (DEMO ? '#/clips' : '');
  if (!url) return '<p class="hint">El formulario para subir clips aún no está puesto.</p>';
  return `<a class="pk-btn clip-up" href="${esc(url)}" ${url.startsWith('http') ? 'target="_blank" rel="noopener noreferrer"' : ''}>Subir un clip</a>`;
}

function filterHtml(sel) {
  // in standings order, like the tower and every other list of the six
  const players = store.view?.order || [];
  const pill = (key, label, color) => `<a class="clip-filter${sel === key ? ' on' : ''}" style="--c:${color}" href="#/clips${key ? `?jugador=${encodeURIComponent(key)}` : ''}" ${sel === key ? 'aria-current="true"' : ''}>${esc(label)}</a>`;
  return `<nav class="clip-filters" aria-label="Filtrar por jugador">${pill('', 'Todos', 'var(--muted)')}${players.map(p => pill(String(p.key).toLowerCase(), p.name, p.color)).join('')}</nav>`;
}

// Pure: the size of each card in a wide grid of 6 tracks (a normal card takes 2), so no row is
// left with a hole: the newest leads as a big screen (4 tracks, 2 rows) with two cards beside it
// and the rest go three a row; when the last row would have one or two cards, the last four or
// two become halves (3 tracks). Two or four clips are halves; one is the big screen alone.
export function clipSizes(n) {
  if (n <= 0) return [];
  if (n === 1) return ['big'];
  if (n === 2 || n === 4) return Array(n).fill('half');
  const out = ['big', ...Array(n - 1).fill('')];
  const rest = (n - 3) % 3;
  if (rest === 2) out.fill('half', n - 2);
  else if (rest === 1) out.fill('half', n - 4);
  return out;
}

function cardHtml(c, shift, size = '') {
  const who = (c.players || []).map(k => { const p = viewOf(k); return p ? playerLink(p) : ''; }).filter(Boolean).join(', ');
  const at = Date.parse(c.at);
  const title = c.title || (who ? 'Clip' : 'Clip del reto');
  const canEmbed = !!embedUrl(c.url);
  const color = viewOf(c.players?.[0])?.color || 'var(--accent)';
  return `<article class="clip${size ? ` ${size}` : ''}" style="--c:${color}" data-id="${esc(c.id)}">
      <div class="clip-media">${canEmbed
        ? `<button type="button" class="clip-play" data-play="${esc(c.id)}" aria-label="Ver clip: ${esc(title)}"><span aria-hidden="true">▶</span> Ver clip</button>`
        : `<a class="clip-play" href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">Ver en ${esc(PLATFORM_ES[c.platform] || 'la web')} ↗</a>`}
        <span class="clip-platform">${esc(PLATFORM_ES[c.platform] || '')}</span></div>
      <div class="clip-body">
        <h3>${c.title ? `🔥 ${esc(c.title)}` : esc(title)}</h3>
        <p class="clip-meta">${who ? `Sale ${who}` : 'Sin jugadores marcados'}${c.by ? ` · lo sube ${esc(c.by)}` : ''}${Number.isFinite(at) ? ` · ${esc(fmtWhen.format(at + shift))}` : ''}</p>
      </div>
    </article>`;
}

// Repaints only what changed: a refresh with the same clips leaves the page (and the focus) alone.
function render(root, params) {
  const html = pageHtml(params);
  if (html === st.drawn && root.querySelector('#clip-h')) return;
  st.drawn = html;
  keepUi(root, () => { root.innerHTML = html; });
}

function pageHtml(params) {
  const sel = String(params?.query?.get('jugador') || '').toLowerCase();
  const head = `<div class="block-head"><h2 id="clip-h">Clips</h2>
      <p class="hint">Las mejores jugadas (y las peores) de los seis. Sube el clip a Medal, YouTube, Twitch, TikTok o Streamable y pega el enlace en el formulario: sale aquí en la siguiente actualización.</p></div>`;
  const top = `<div class="clip-top">${formButton()}</div>`;
  if (st.clips == null) {
    return `<section class="block" aria-labelledby="clip-h">${head}${top}${st.error ? `<p class="empty">No se pudieron cargar los clips (${esc(st.error.message)}).</p>` : loadingHtml('Cargando clips…', 3)}</section>`;
  }
  const shift = DEMO ? store.demoShift : 0;
  const list = sel ? st.clips.filter(c => (c.players || []).includes(sel)) : st.clips;
  const p = sel ? viewOf(sel) : null;
  const empty = st.clips.length
    ? `<p class="empty clip-empty">Aún no hay clips de ${esc(p?.name || 'este jugador')}. <a href="#/clips">Ver todos</a></p>`
    : '<p class="empty clip-empty">Aún no hay ningún clip. Sé el primero en dejar a alguien en evidencia.</p>';
  return `<section class="block" aria-labelledby="clip-h">${head}
      <div class="clip-bar">${filterHtml(sel)}${top}</div>
      ${list.length ? `<div class="clips">${list.map((c, i, all) => cardHtml(c, shift, clipSizes(all.length)[i])).join('')}</div>` : empty}
    </section>`;
}

function onClick(e) {
  const b = e.target.closest('[data-play]');
  if (!b) return;
  const c = st.clips?.find(x => x.id === b.dataset.play);
  const src = c && embedUrl(c.url);
  if (!src) return;
  const box = b.closest('.clip-media');
  box.classList.add('playing');
  box.innerHTML = `<iframe src="${esc(src)}" title="${esc(c.title || 'Clip')}" allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowfullscreen loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  // the button is gone: the keyboard goes on from the player, not from the top of the page
  box.querySelector('iframe')?.focus();
}

let lastRoot = null, lastParams = null;
export const clipsPage = {
  title: 'Clips',
  mount(root, params) {
    lastRoot = root; lastParams = params;
    st.drawn = '';
    if (st.clips == null) st.error = null; // a failure of an earlier visit is retried, not shown
    root.addEventListener('click', onClick);
    render(root, params);
    fetchClips().then(c => { if (c) { st.clips = c; st.error = null; } }).catch(e => { st.error = e; })
      .finally(() => { if (lastRoot === root && mounted(root)) render(root, lastParams); });
  },
  update(root, params) {
    lastParams = params;
    // new clips arrive with the collector pass; never repaint a clip that is playing
    if (root.querySelector('.clip-media.playing')) return;
    // (the first call also comes when state.json arrives: names and filters need it)
    // (a failed refresh keeps the clips on screen; with none yet, it says so)
    fetchClips().then(c => { if (c) { st.clips = c; st.error = null; } }).catch(e => { if (st.clips == null) st.error = e; })
      .finally(() => { if (mounted(root) && !root.querySelector('.clip-media.playing')) render(root, lastParams); });
  },
  unmount() {
    lastRoot?.removeEventListener('click', onClick);
    lastRoot = null;
  },
};

