// Data Dragon (Riot's static CDN): version, champion, item, summoner spell and rune names
// and icons. Each set is fetched once, trimmed to {name, image} and cached in memory and
// in sessionStorage per version, so moving between pages does not download it again.
// Depends only on fresh.js, so any page (and shared.js) can import it.
import { request } from './fresh.js';

export const DDRAGON = 'https://ddragon.leagueoflegends.com';
const LANG = 'es_ES';

const escAttr = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const dd = { version: null };
const sets = {};      // name -> trimmed data once loaded
const pending = {};   // name -> promise

function readCache(key) {
  try { const raw = sessionStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function writeCache(key, value) {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or disabled: memory only */ }
}

// Version: the one the collector wrote in state.json (preferred, it matches the data) or
// the newest from the Data Dragon versions API. Returns null when both are unavailable.
export async function resolveVersion(preferred) {
  if (dd.version) return dd.version;
  if (preferred) { dd.version = preferred; return dd.version; }
  const cached = readCache('dd:version');
  if (cached) { dd.version = cached; return dd.version; }
  try {
    const res = await request(`${DDRAGON}/api/versions.json`, { read: 'json', cache: 'default' });
    const list = res.ok ? res.body : [];
    if (list[0]) { dd.version = list[0]; writeCache('dd:version', dd.version); }
  } catch { /* no icons */ }
  return dd.version;
}

// Data Dragon descriptions carry markup (<br>, <lol-uikit-…>, <b>…): plain text for tooltips.
const plain = html => String(html || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

// Trims each Data Dragon file to what the pages use.
const TRIM = {
  champion(json) {
    const byId = {}, byKey = {};
    for (const c of Object.values(json.data || {})) {
      // tags: ['Marksman', …]; info: Riot's 0-10 ratings (attack ≈ physical damage, magic ≈ magic damage)
      const row = { id: c.id, name: c.name, tags: c.tags || [], info: c.info || null };
      byId[c.id.toLowerCase()] = row;
      byKey[c.key] = row;
    }
    return { byId, byKey };
  },
  item(json) {
    const out = {};
    for (const [id, it] of Object.entries(json.data || {})) out[id] = { name: it.name };
    return out;
  },
  summoner(json) {
    const out = {};
    for (const s of Object.values(json.data || {})) {
      out[s.key] = { name: s.name, img: s.image?.full || `${s.id}.png`, desc: plain(s.description), cd: s.cooldownBurn || '' };
    }
    return out;
  },
  runesReforged(json) {
    const out = {};
    for (const style of json || []) {
      out[style.id] = { name: style.name, icon: style.icon, style: true };
      for (const slot of style.slots || []) for (const r of slot.runes || []) out[r.id] = { name: r.name, icon: r.icon, desc: plain(r.shortDesc), tree: style.name };
    }
    return out;
  },
};

// Loads one set ('champion', 'item', 'summoner', 'runesReforged'). Resolves to the trimmed
// data, or null when Data Dragon cannot be reached (pages then show names without icons).
export function loadSet(name) {
  if (sets[name]) return Promise.resolve(sets[name]);
  if (pending[name]) return pending[name];
  pending[name] = (async () => {
    const v = await resolveVersion();
    if (!v) return null;
    const key = `dd:${v}:${LANG}:${name}:2`; // :2 = champions with tags and info, runes and spells with descriptions
    let data = readCache(key);
    if (!data) {
      try {
        const res = await request(`${DDRAGON}/cdn/${v}/data/${LANG}/${name}.json`, { read: 'json', cache: 'default', timeout: 60e3 });
        if (!res.ok) return null;
        data = TRIM[name](res.body);
        writeCache(key, data);
      } catch { return null; }
    }
    sets[name] = data;
    return data;
  })().finally(() => { delete pending[name]; });
  return pending[name];
}
export const loadSets = (...names) => Promise.all(names.map(loadSet));

/* ---------- champions ---------- */
// Champion names in match data are Data Dragon ids ('LeeSin'); bans only carry the numeric key.
function champRow(name) {
  const k = String(name || '').toLowerCase();
  return sets.champion?.byId[k] || null;
}
export function champName(name) { return champRow(name)?.name || name; }
export function champByKey(key) { return sets.champion?.byKey[String(key)] || null; }
function champId(name) {
  const row = champRow(name);
  return row ? row.id : String(name || '').toLowerCase() === 'fiddlesticks' ? 'Fiddlesticks' : name;
}
export function champImg(name, cls = 'champ', size = 42) {
  if (!dd.version || !name) return `<span class="${cls}"></span>`;
  return `<img class="${cls}" src="${DDRAGON}/cdn/${escAttr(dd.version)}/img/champion/${escAttr(champId(name))}.png" alt="${escAttr(champName(name))}" loading="lazy" width="${size}" height="${size}">`;
}

/* ---------- other icons ---------- */
export const profileIconUrl = id => (dd.version && id != null ? `${DDRAGON}/cdn/${escAttr(dd.version)}/img/profileicon/${escAttr(id)}.png` : '');

export function itemName(id) { return sets.item?.[id]?.name || (id ? `Objeto ${id}` : ''); }
export function itemImg(id, cls = 'ico') {
  if (!id) return `<span class="${cls} empty-slot" aria-hidden="true"></span>`;
  const name = itemName(id);
  if (!dd.version) return `<span class="${cls}" title="${escAttr(name)}"></span>`;
  return `<img class="${cls}" src="${DDRAGON}/cdn/${escAttr(dd.version)}/img/item/${escAttr(id)}.png" alt="${escAttr(name)}" title="${escAttr(name)}" loading="lazy" width="24" height="24">`;
}

export function spellName(id) { return sets.summoner?.[id]?.name || ''; }
export function spellImg(id, cls = 'ico') {
  const s = sets.summoner?.[id];
  if (!s || !dd.version) return `<span class="${cls}" title="${escAttr(spellName(id))}"></span>`;
  return `<img class="${cls}" src="${DDRAGON}/cdn/${escAttr(dd.version)}/img/spell/${escAttr(s.img)}" alt="${escAttr(s.name)}" title="${escAttr(s.name)}" loading="lazy" width="22" height="22">`;
}

export function runeName(id) { return sets.runesReforged?.[id]?.name || ''; }
export function runeImg(id, cls = 'ico') {
  const r = sets.runesReforged?.[id];
  if (!r) return `<span class="${cls}"></span>`;
  return `<img class="${cls}" src="${DDRAGON}/cdn/img/${escAttr(r.icon)}" alt="${escAttr(r.name)}" title="${escAttr(r.name)}" loading="lazy" width="22" height="22">`;
}

/* ---------- the live game page: skins, tooltips, champion profile ---------- */
export function champInfo(key) { return sets.champion?.byKey[String(key)] || null; }
// Square crop of a champion's skin art (skin = spectator's lastSelectedSkinIndex, the Data Dragon skin num).
export function skinTileUrl(key, skin = 0) {
  const row = champInfo(key);
  return row ? `${DDRAGON}/cdn/img/champion/tiles/${escAttr(row.id)}_${Number(skin) || 0}.jpg` : '';
}
export function skinSplashUrl(key, skin = 0) {
  const row = champInfo(key);
  return row ? `${DDRAGON}/cdn/img/champion/splash/${escAttr(row.id)}_${Number(skin) || 0}.jpg` : '';
}
export function spellInfo(id) { return sets.summoner?.[id] || null; }
export function runeInfo(id) { return sets.runesReforged?.[id] || null; }
// Icon with a tooltip that says what it does (name, then the description).
export function spellIcon(id, cls = 'ico') {
  const s = spellInfo(id);
  if (!s || !dd.version) return `<span class="${cls}"></span>`;
  const tip = `${s.name}${s.cd ? ` (${s.cd} s)` : ''}: ${s.desc}`;
  return `<img class="${cls}" src="${DDRAGON}/cdn/${escAttr(dd.version)}/img/spell/${escAttr(s.img)}" alt="${escAttr(s.name)}" title="${escAttr(tip)}" loading="lazy" width="22" height="22">`;
}
export function runeIcon(id, cls = 'ico') {
  const r = runeInfo(id);
  if (!r) return `<span class="${cls}"></span>`;
  const tip = r.style ? `Rama ${r.name}` : `${r.name} (${r.tree}): ${r.desc}`;
  return `<img class="${cls}" src="${DDRAGON}/cdn/img/${escAttr(r.icon)}" alt="${escAttr(r.name)}" title="${escAttr(tip)}" loading="lazy" width="22" height="22">`;
}
