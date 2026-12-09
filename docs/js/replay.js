// Replay tab of the match page (#/partida/<id>?tab=reproductor&t=843): the game re-created on the
// minimap from the stored timeline (timelines/<id>.json, one frame per minute).
//
// What is real and what is not:
// - Positions are Riot's, once a minute, plus the exact spot of every kill, objective and plate
//   (victims always; killers when the spot fits their path). In between they are interpolated
//   linearly, except when a straight slide is impossible (faster than a champion walks, or a long
//   jump back to base, i.e. a recall): then the token jumps half way through.
// - Death time comes from the kill event; respawn is estimated with the death timer by level and
//   minute (BRW table below). Checked against Riot's totalTimeSpentDead on the 65 stored games
//   (08/12/2026): median estimate/real 1,003, 80% of players within ±10%. Each player's respawns are
//   then scaled so that their total matches totalTimeSpentDead.
// - Team gold is interpolated between frames; kills, towers and dragons are counted from events.
//
// Performance: the SVG is built once; each animation frame only moves the 10 champion groups
// (transform), toggles the few markers inside the visible window and updates texts that changed.
import { esc, fmtInt, fmtDur, playerLink } from './shared.js';
import { champName, champImg } from './ddragon.js';
import { toPixel, minimapSvg, STRUCTURES, FOUNTAIN, MAP_SIZE } from './minimap.js';
import { lineChart } from './charts.js';

export const SPEEDS = [1, 2, 4, 8];
export const DEFAULT_SPEED = 8; // ×1 is real time: a 30-minute game would take 30 minutes

const SIDE = { 100: { cls: 'blue', name: 'equipo azul', short: 'Azul', color: 'var(--side-blue)' }, 200: { cls: 'red', name: 'equipo rojo', short: 'Rojo', color: 'var(--side-red)' } };
const other = t => (t === 100 ? 200 : 100);

/* ---------- pure model ---------- */
// Base respawn time by level (s), then +0.425% per 30 s from minute 15, +0.30% from 30 and
// +1.45% from 45, capped at +50% (community description of the death timer; verified above).
const BRW = [10, 10, 12, 12, 14, 16, 20, 25, 28, 32.5, 35, 37.5, 40, 42.5, 45, 47.5, 50, 52.5, 55, 57.5];
export function deathSeconds(level, tSec) {
  const m = tSec / 60;
  let f = 0;
  if (m > 15) f += Math.min(m - 15, 15) * 2 * 0.00425;
  if (m > 30) f += Math.min(m - 30, 15) * 2 * 0.003;
  if (m > 45) f += Math.min(m - 45, 10) * 2 * 0.0145;
  return BRW[Math.min(Math.max(Math.round(level) || 1, 1), BRW.length) - 1] * (1 + Math.min(f, 0.5));
}

const LANE = { TOP_LANE: 'top', MID_LANE: 'mid', BOT_LANE: 'bot' };
const TOWER = { OUTER_TURRET: 'la torre exterior', INNER_TURRET: 'la torre interior', BASE_TURRET: 'la torre del inhibidor', NEXUS_TURRET: 'una torre del nexo' };
const DRAKE = {
  FIRE_DRAGON: 'al dragón infernal', WATER_DRAGON: 'al dragón del océano', EARTH_DRAGON: 'al dragón de montaña',
  AIR_DRAGON: 'al dragón de las nubes', HEXTECH_DRAGON: 'al dragón hextech', CHEMTECH_DRAGON: 'al dragón quimtech', ELDER_DRAGON: 'al dragón ancestral',
};
const EPIC = { BARON_NASHOR: ['al Barón Nashor', 'B'], RIFTHERALD: ['al Heraldo de la Grieta', 'H'], HORDE: ['a una larva del Vacío', 'L'], ATAKHAN: ['a Atakhan', 'A'] };
const SOUL = { Infernal: 'infernal', Ocean: 'del océano', Mountain: 'de montaña', Cloud: 'de las nubes', Hextech: 'hextech', Chemtech: 'quimtech' };
const MULTI = { 2: 'Doble kill', 3: 'Triple kill', 4: 'Cuádruple kill', 5: 'Pentakill' };
// Bar and list categories (colours in style.css, validated for colour blindness).
export const CATS = { kill: 'Kills', build: 'Torres e inhibidores', dragon: 'Dragones', epic: 'Barón, Heraldo, larvas y Atakhan', plate: 'Placas' };

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const upper = (arr, t) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= t) lo = m + 1; else hi = m; } return lo; };
const listEs = xs => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);

// Builds everything the replay needs from the trimmed timeline and the match model (match.js).
export function buildReplay(tl, M) {
  const fi = n => tl.frameFields.indexOf(n);
  const iX = fi('x'), iY = fi('y'), iG = fi('totalGold'), iL = fi('level');
  const step = tl.frameInterval || 60000;
  const frames = tl.frames.map((rows, i) => ({ t: (tl.frameTimes?.[i] ?? i * step) / 1000, rows })).filter(f => f.rows);
  const fT = frames.map(f => f.t);
  const dur = Math.max(M.m.duration || 0, fT[fT.length - 1] || 0);
  const pids = tl.participantIds;
  const col = new Map(pids.map((pid, j) => [pid, j]));
  const P = pid => M.byId.get(pid);
  const teamOf = pid => P(pid)?.teamId;
  const isChamp = pid => col.has(pid);
  const frameAt = t => Math.max(0, upper(fT, t) - 1);
  const cell = (i, pid, k) => Number(frames[i]?.rows[col.get(pid)]?.[k]);

  const evs = (tl.events || []).map(e => ({ ...e, t: (e.t || 0) / 1000 })).sort((a, b) => a.t - b.t);

  // --- tracks: keyframes and deaths per champion
  const tracks = new Map();
  for (const pid of pids) {
    const keys = [];
    frames.forEach((f, i) => { const x = cell(i, pid, iX), y = cell(i, pid, iY); if (Number.isFinite(x) && Number.isFinite(y)) keys.push({ t: f.t, x, y }); });
    tracks.set(pid, { pid, team: teamOf(pid), keys, deaths: [] });
  }
  const frameLerp = (tr, t) => { // position from the minute frames only (plausibility check)
    const k = tr.keys, j = upper(k.map(q => q.t), t);
    const a = k[j - 1] || k[0], b = k[j] || a;
    const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
  };
  const extra = new Map(pids.map(pid => [pid, []]));
  for (const e of evs) {
    if (e.x == null || e.y == null) continue;
    if (e.type === 'CHAMPION_KILL' && isChamp(e.victimId)) {
      const tr = tracks.get(e.victimId);
      tr.deaths.push({ td: e.t, x: e.x, y: e.y, d: deathSeconds(cell(frameAt(e.t), e.victimId, iL), e.t) });
    }
    const k = e.killerId;
    if (isChamp(k) && ['CHAMPION_KILL', 'ELITE_MONSTER_KILL', 'BUILDING_KILL', 'TURRET_PLATE_DESTROYED'].includes(e.type)) {
      if (dist(frameLerp(tracks.get(k), e.t), e) <= 2500) extra.get(k).push({ t: e.t, x: e.x, y: e.y });
    }
  }
  for (const tr of tracks.values()) {
    const total = Number(P(tr.pid)?.totalTimeSpentDead) || 0;
    const est = tr.deaths.reduce((s, d) => s + Math.min(d.d, Math.max(0, dur - d.td)), 0);
    const scale = total > 0 && est > 0 ? Math.min(1.35, Math.max(0.75, total / est)) : 1;
    tr.deaths.forEach((d, i) => {
      const next = tr.deaths[i + 1];
      d.tr = Math.min(d.td + d.d * scale, dur, next ? next.td - 0.5 : Infinity);
    });
    const dead = t => tr.deaths.some(d => t >= d.td && t < d.tr);
    const fountain = FOUNTAIN[tr.team] || FOUNTAIN[100];
    const keys = [...tr.keys, ...extra.get(tr.pid)].filter(q => !dead(q.t));
    for (const d of tr.deaths) {
      keys.push({ t: d.td, x: d.x, y: d.y });
      if (d.tr < dur) keys.push({ t: d.tr, x: fountain.x, y: fountain.y, spawn: true });
    }
    keys.sort((a, b) => a.t - b.t);
    tr.keys = keys.filter((q, i) => !(keys[i + 1] && keys[i + 1].t - q.t < 0.01));
    tr.kt = tr.keys.map(q => q.t);
    tr.fountain = fountain;
  }

  // --- events for the map, the bar and the list
  const who = pid => {
    const p = P(pid);
    if (!p) return 'Alguien';
    const c = esc(champName(p.championName));
    return p.me ? `<b class="rp-me" style="--c:${p.me.color}">${esc(p.me.name)}</b> (${c})` : c;
  };
  const tags = new Map(); // CHAMPION_SPECIAL_KILL folded into the kill it belongs to
  const kills = evs.filter(e => e.type === 'CHAMPION_KILL');
  for (const s of evs.filter(e => e.type === 'CHAMPION_SPECIAL_KILL')) {
    let best = null;
    for (const k of kills) if (k.killerId === s.killerId && Math.abs(k.t - s.t) <= 1 && (!best || Math.abs(k.t - s.t) < Math.abs(best.t - s.t))) best = k;
    if (!best) continue;
    const label = s.killType === 'KILL_FIRST_BLOOD' ? 'Primera sangre' : s.killType === 'KILL_ACE' ? 'Ace' : s.killType === 'KILL_MULTI' ? MULTI[s.multiKillLength] : null;
    if (label) tags.set(best, [...(tags.get(best) || []), label]);
  }
  const events = [];
  const score = { kills: { 100: [], 200: [] }, towers: { 100: [], 200: [] }, dragons: { 100: [], 200: [] } };
  let lastDrakeTeam = 0;
  for (const e of evs) {
    const k = isChamp(e.killerId) ? e.killerId : null;
    if (e.type === 'CHAMPION_KILL') {
      const vt = teamOf(e.victimId);
      const team = k && teamOf(k) !== vt ? teamOf(k) : other(vt);
      if (k && teamOf(k) !== vt) score.kills[team].push(e.t);
      const helpers = (e.assistingParticipantIds || []).filter(isChamp).map(who);
      const text = k
        ? `${who(k)} mata a ${who(e.victimId)}${helpers.length ? ` con ayuda de ${listEs(helpers)}` : ''}`
        : `${who(e.victimId)} muere ejecutado`;
      events.push({ t: e.t, cat: 'kill', team, x: e.x, y: e.y, text, tags: tags.get(e) || [] });
    } else if (e.type === 'BUILDING_KILL') {
      const inhib = e.buildingType === 'INHIBITOR_BUILDING';
      const lane = LANE[e.laneType] || '';
      const name = inhib ? `el inhibidor de ${lane} del ${SIDE[e.teamId]?.name}` : e.towerType === 'NEXUS_TURRET' ? `una torre del nexo del ${SIDE[e.teamId]?.name}` : `${TOWER[e.towerType] || 'una torre'} de ${lane} del ${SIDE[e.teamId]?.name}`;
      const team = other(e.teamId);
      if (!inhib) score.towers[team].push(e.t);
      events.push({ t: e.t, cat: 'build', glyph: inhib ? 'I' : 'T', team, x: e.x, y: e.y, owner: e.teamId, inhib, text: k ? `${who(k)} destruye ${name}` : `Cae ${name}` });
    } else if (e.type === 'TURRET_PLATE_DESTROYED') {
      const name = `una placa de la torre de ${LANE[e.laneType] || ''} del ${SIDE[e.teamId]?.name}`;
      events.push({ t: e.t, cat: 'plate', team: other(e.teamId), x: e.x, y: e.y, text: k ? `${who(k)} se lleva ${name}` : `Cae ${name}` });
    } else if (e.type === 'ELITE_MONSTER_KILL') {
      const team = SIDE[e.killerTeamId] ? e.killerTeamId : teamOf(k);
      const drake = e.monsterType === 'DRAGON';
      const name = drake ? DRAKE[e.monsterSubType] || 'al dragón' : (EPIC[e.monsterType] || ['a un monstruo épico'])[0];
      if (drake) { score.dragons[team]?.push(e.t); lastDrakeTeam = team; }
      const glyph = drake ? (e.monsterSubType === 'ELDER_DRAGON' ? 'E' : 'D') : (EPIC[e.monsterType] || [0, '?'])[1];
      events.push({ t: e.t, cat: drake ? 'dragon' : 'epic', glyph, team, x: e.x, y: e.y, text: k ? `${who(k)} mata ${name}` : `El ${SIDE[team]?.name || 'equipo'} mata ${name}` });
    } else if (e.type === 'DRAGON_SOUL_GIVEN') {
      const team = SIDE[e.teamId] ? e.teamId : lastDrakeTeam;
      const soul = SOUL[e.name] || esc(e.name || '');
      events.push({ t: e.t, cat: 'dragon', team, text: SIDE[team] ? `El ${SIDE[team].name} consigue el alma ${soul}` : `Alma del dragón: ${soul}` });
    } else if (e.type === 'GAME_END') {
      events.push({ t: Math.min(e.t, dur), cat: 'end', team: e.winningTeam, text: SIDE[e.winningTeam] ? `Fin de la partida: gana el ${SIDE[e.winningTeam].name}` : 'Fin de la partida' });
    }
  }
  events.forEach((e, i) => { e.i = i; });

  // --- team gold per frame
  const gold = { 100: [], 200: [] };
  frames.forEach((f, i) => {
    const g = { 100: 0, 200: 0 };
    for (const pid of pids) { const tm = teamOf(pid); if (g[tm] != null) g[tm] += cell(i, pid, iG) || 0; }
    gold[100].push(g[100]); gold[200].push(g[200]);
  });

  return { dur, frames, fT, tracks, events, score, gold, pids };
}

// Position of a champion at second t: { x, y, dead }.
export function posAt(tr, t) {
  for (const d of tr.deaths) if (t >= d.td && t < d.tr) return { x: d.x, y: d.y, dead: true };
  const k = tr.keys;
  if (!k.length) return { x: tr.fountain.x, y: tr.fountain.y, dead: false };
  const j = upper(tr.kt, t);
  const a = k[j - 1], b = k[j];
  if (!a) return { x: b.x, y: b.y, dead: false };
  if (!b) return { x: a.x, y: a.y, dead: false };
  const dt = b.t - a.t, f = dt > 0 ? (t - a.t) / dt : 1, d = dist(a, b);
  const homeward = dist(b, tr.fountain) < 3000 && !a.spawn;
  if (d / Math.max(dt, 0.001) > 700 || (homeward && d > 4000)) {
    const q = f < 0.5 ? a : b; // recall, teleport or a gap a champion cannot walk: jump half way
    return { x: q.x, y: q.y, dead: false };
  }
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, dead: false };
}

// Team gold at second t (linear between minute frames).
export function goldAt(R, team, t) {
  const g = R.gold[team];
  if (!g.length) return 0;
  const i = Math.max(0, upper(R.fT, t) - 1);
  if (i >= g.length - 1) return g[g.length - 1];
  const f = (t - R.fT[i]) / (R.fT[i + 1] - R.fT[i] || 1);
  return g[i] + (g[i + 1] - g[i]) * Math.min(1, Math.max(0, f));
}
export const countAt = (arr, t) => upper(arr, t);

/* ---------- view ---------- */
const fmtK = n => `${(n / 1000).toFixed(1).replace('.', ',')} k`;
const iconUrl = name => (champImg(name, 'x').match(/src="([^"]+)"/) || [])[1] || ''; // Data Dragon icon of the champion

function tokenSvg(p) {
  const R = p.me ? 17 : 14;
  const side = SIDE[p.teamId] || SIDE[100];
  const url = iconUrl(p.championName);
  const title = `${p.me ? `${p.me.name} · ` : ''}${champName(p.championName)}`;
  const face = url
    ? `<image href="${esc(url)}" x="${-R}" y="${-R}" width="${2 * R}" height="${2 * R}" clip-path="url(#rp-c${R})"/>`
    : `<circle r="${R}" class="rp-face"/><text class="rp-init" dy="4">${esc(champName(p.championName).slice(0, 2))}</text>`;
  return `<g class="rp-tok ${side.cls}${p.me ? ' me' : ''}" data-pid="${p.participantId}" transform="translate(-99 -99)"><title>${esc(title)}</title>
    ${p.me ? `<circle class="rp-halo" r="${R + 6}"/>` : ''}<circle class="rp-ring" r="${R + 2.5}"/>${face}
    ${p.me ? `<text class="rp-name" y="${R + 16}">${esc(p.me.name)}</text>` : ''}</g>`;
}

function markerSvg(e) {
  const [px, py] = toPixel(e.x, e.y);
  const side = SIDE[e.team]?.cls || '';
  const body = e.cat === 'kill' ? '<circle r="11"/><path d="M-5-5L5 5M5-5L-5 5"/>'
    : e.cat === 'plate' ? '<circle r="6"/>'
      : `<circle r="12"/><text dy="4.5">${esc(e.glyph || '')}</text>`;
  return `<g class="rp-mk k-${e.cat} ${side}" transform="translate(${px.toFixed(1)} ${py.toFixed(1)})" data-i="${e.i}" style="display:none"><g class="rp-mk-in">${body}</g></g>`;
}

function structSvg(s, i) {
  const [px, py] = toPixel(s.x, s.y);
  const inhib = s.kind === 'INHIBITOR';
  const shape = inhib ? '<rect x="-5" y="-5" width="10" height="10" rx="1.5" transform="rotate(45)"/>' : '<rect x="-5" y="-5" width="10" height="10" rx="2"/>';
  return `<g class="rp-st ${SIDE[s.team].cls}${inhib ? ' inh' : ''}" data-s="${i}" transform="translate(${px.toFixed(1)} ${py.toFixed(1)})">${shape}<path class="rp-x" d="M-4.5-4.5L4.5 4.5M4.5-4.5L-4.5 4.5"/></g>`;
}

// Which structure an event destroyed: the closest one of that team and kind (always < 50 units).
function matchStructures(events) {
  const falls = STRUCTURES.map(() => []);
  for (const e of events) {
    if (e.cat !== 'build') continue;
    let best = -1, bd = Infinity;
    STRUCTURES.forEach((s, i) => {
      if (s.team !== e.owner || (s.kind === 'INHIBITOR') !== e.inhib) return;
      const d = dist(s, e);
      if (d < bd) { bd = d; best = i; }
    });
    if (best >= 0 && bd < 600) falls[best].push(e.t);
  }
  return falls;
}

const playIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"/></svg>';
const pauseIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z"/></svg>';

// Kept across remounts of the same match (Data Dragon arriving, switching tabs): time, playing, speed.
const memo = { id: null, t: 0, playing: false, speed: DEFAULT_SPEED, plates: false };

// Mounts the replay in `box`. opts = { M, tl, id, t0 (s or null), team (point of view), onTime(t) }.
export function mountReplay(box, opts) {
  const { M, tl, id } = opts;
  const R = buildReplay(tl, M);
  if (memo.id !== id) Object.assign(memo, { id, t: 0, playing: false });
  if (opts.t0 != null && Number.isFinite(opts.t0)) memo.t = opts.t0;
  const S = { t: Math.min(Math.max(0, memo.t), R.dur), playing: false, raf: 0, last: 0, urlAt: 0, cur: -2, userScroll: 0 };
  const team = opts.team || 100, opp = other(team);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const parts = [...M.parts].sort((a, b) => (a.me ? 1 : 0) - (b.me ? 1 : 0)); // challenge players drawn on top
  const mapped = R.events.filter(e => e.x != null && e.y != null);
  const layers = `<defs><clipPath id="rp-c14"><circle r="14"/></clipPath><clipPath id="rp-c17"><circle r="17"/></clipPath></defs>
    <g class="rp-structs">${STRUCTURES.map(structSvg).join('')}</g>
    <g class="rp-mks">${mapped.map(markerSvg).join('')}</g>
    <g class="rp-toks">${parts.map(tokenSvg).join('')}</g>`;
  const svg = minimapSvg({ layers, cls: 'rp-svg', label: 'Minimapa con la posición de los diez campeones' });

  const marks = R.events.filter(e => CATS[e.cat]).map(e => `<i class="rp-tick k-${e.cat}" style="left:${((e.t / R.dur) * 100).toFixed(2)}%"></i>`).join('');
  const legend = Object.entries(CATS).filter(([k]) => R.events.some(e => e.cat === k)).map(([k, l]) => `<span class="rp-leg"><i class="rp-tick k-${k}"></i>${esc(l)}</span>`).join('');
  const teamBox = tm => {
    const names = M.ours.filter(p => p.teamId === tm).map(p => playerLink(p.me)).join(', ');
    return `<div class="rp-team ${SIDE[tm].cls}">
      <span class="rp-tname"><span class="side-dot"></span>${SIDE[tm].short}${names ? ` <small>${names}</small>` : ''}</span>
      <span class="rp-kills" data-v="k${tm}">0</span>
      <span class="rp-sub"><span><b data-v="g${tm}">0 k</b> oro</span><span class="rp-obj"><b data-v="t${tm}">0 torres</b><b data-v="d${tm}">0 dragones</b></span></span>
    </div>`;
  };
  const items = R.events.map(e => `<li class="rp-ev k-${e.cat} ${SIDE[e.team]?.cls || ''} fut" data-i="${e.i}"><button type="button" data-t="${e.t}">
      <time>${fmtDur(e.t)}</time><span class="rp-ev-txt">${e.text}${(e.tags || []).map(x => ` <span class="rp-tag">${esc(x)}</span>`).join('')}</span></button></li>`).join('');
  const speeds = SPEEDS.map(v => `<button type="button" class="seg${v === memo.speed ? ' on' : ''}" data-speed="${v}" aria-pressed="${v === memo.speed}">×${v}</button>`).join('');
  const who = M.ours.filter(p => p.teamId === team).map(p => playerLink(p.me)).join(' y ');

  box.innerHTML = `<div class="rp${memo.plates ? ' with-plates' : ''}">
    <div class="rp-stage">
      <div class="rp-main">
        <div class="rp-score">${teamBox(100)}<span class="rp-clock" data-v="clock">0:00</span>${teamBox(200)}</div>
        <div class="rp-map mm-map">${svg}</div>
        <div class="rp-ctrl">
          <button type="button" class="rp-play" aria-label="Reproducir">${playIcon}</button>
          <div class="rp-bar"><div class="rp-marks" aria-hidden="true">${marks}</div><div class="rp-fill" aria-hidden="true"></div>
            <input type="range" class="rp-range" min="0" max="${Math.ceil(R.dur)}" step="any" value="0" aria-label="Momento de la partida"></div>
          <span class="rp-time"><span data-v="time">0:00</span> / ${fmtDur(R.dur)}</span>
          <div class="segs rp-speeds" role="group" aria-label="Velocidad">${speeds}</div>
        </div>
        <div class="rp-legend">${legend}</div>
        <p class="hint rp-note">El movimiento entre minutos es interpolado: Riot da la posición una vez por minuto. La reaparición tras morir es estimada.</p>
      </div>
      <aside class="rp-side" aria-labelledby="rp-ev-h">
        <div class="rp-side-head"><h3 id="rp-ev-h">Eventos</h3>
          ${R.events.some(e => e.cat === 'plate') ? `<button type="button" class="rp-plates" aria-pressed="${memo.plates}">Placas</button>` : ''}</div>
        <ol class="rp-list">${items}</ol>
      </aside>
    </div>
    <section class="chart-block rp-chart" aria-labelledby="rp-gd-h">
      <div class="block-head"><h3 id="rp-gd-h">Ventaja de oro${who ? ` del equipo de ${who}` :` del ${SIDE[team].name}`}</h3>
        <p class="hint">La línea vertical es el momento del reproductor; toca la gráfica para saltar a ese minuto.</p></div>
      <div class="chart" id="rp-gold"></div>
    </section>
  </div>`;

  const q = s => box.querySelector(s);
  const range = q('.rp-range'), fill = q('.rp-fill'), play = q('.rp-play'), list = q('.rp-list');
  const vals = {};
  box.querySelectorAll('[data-v]').forEach(el => { vals[el.dataset.v] = { el, v: el.textContent }; });
  const setText = (k, v) => { const o = vals[k]; if (o && o.v !== v) { o.v = v; o.el.textContent = v; } };
  // A token never touches the edge of the map: in the fountain (a corner) half of it, and the name
  // under a challenge player's face, would be cut. Edge = the outer ring (halo 23 + its stroke for a
  // challenge player, ring 16.5 otherwise) plus a few units of air; below a challenge player, the name.
  const toks = [...box.querySelectorAll('.rp-tok')].map(el => {
    const me = el.classList.contains('me'), edge = me ? 30 : 22;
    return { el, tr: R.tracks.get(Number(el.dataset.pid)), dead: null, lo: edge, hiX: MAP_SIZE - edge, hiY: MAP_SIZE - (me ? 44 : edge) };
  });
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const mkEls = new Map([...box.querySelectorAll('.rp-mk')].map(el => [Number(el.dataset.i), el]));
  const mkTimes = mapped.map(e => e.t);
  let shown = new Set();
  const falls = matchStructures(R.events);
  const stEls = [...box.querySelectorAll('.rp-st')].map((el, i) => ({ el, falls: falls[i], inhib: STRUCTURES[i].kind === 'INHIBITOR', down: false }));
  const liEls = [...list.children];
  const evTimes = R.events.map(e => e.t);

  // gold chart with the replay cursor
  const gd = R.fT.map((t, i) => [t / 60, R.gold[team][i] - R.gold[opp][i]]);
  const signed = n => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${fmtK(Math.abs(n))}`;
  const chart = gd.length ? lineChart(q('#rp-gold'), {
    // the team total in neutral ink (the player colours stay for the players)
    series: [{ id: 'gd', name: 'Ventaja', color: 'var(--fg)', points: gd }],
    diverging: { pos: 'var(--fg)', neg: 'var(--muted)', posLabel: `${SIDE[team].short} por delante`, negLabel: `${SIDE[opp].short} por delante` },
    x: { fmt: v => `${Math.round(v)}′` },
    y: { fmt: v => signed(v), zero: true },
    height: { wide: 220, narrow: 190 },
    label: 'Ventaja de oro del equipo por minuto',
    tip: (x, rows) => `<div class="tip-date">Minuto ${Math.round(x)}</div><div class="tip-row">${Math.round(rows[0].y) === 0 ? '<span>Igualados en oro</span>'
      : `<span>${SIDE[rows[0].y > 0 ? team : opp].short} por delante</span><span>${fmtInt.format(Math.round(Math.abs(rows[0].y)))} de oro</span>`}</div>`,
    onPick: x => seek(x * 60),
  }) : null;

  function paint(fromRange = false) {
    const t = S.t;
    for (const k of toks) {
      if (!k.tr) continue;
      const p = posAt(k.tr, t);
      const [px, py] = toPixel(p.x, p.y);
      k.el.setAttribute('transform', `translate(${clamp(px, k.lo, k.hiX).toFixed(1)} ${clamp(py, k.lo, k.hiY).toFixed(1)})`);
      if (p.dead !== k.dead) { k.dead = p.dead; k.el.classList.toggle('dead', p.dead); }
    }
    // markers: visible for `win` game seconds after their moment (about 2.5 s of real time)
    const win = Math.min(24, Math.max(8, 2.5 * memo.speed));
    const now = new Set();
    for (let j = upper(mkTimes, t) - 1; j >= 0 && t - mkTimes[j] <= win; j--) {
      const e = mapped[j], el = mkEls.get(e.i);
      const age = (t - e.t) / win;
      el.style.display = '';
      el.style.opacity = (1 - age * age).toFixed(2);
      if (!reduce) el.firstChild.setAttribute('transform', `scale(${(0.7 + 0.6 * Math.min(1, age * 3)).toFixed(2)})`);
      now.add(el);
    }
    for (const el of shown) if (!now.has(el)) el.style.display = 'none';
    shown = now;
    for (const s of stEls) {
      const down = s.falls.some(ft => t >= ft && (!s.inhib || t < ft + 300));
      if (down !== s.down) { s.down = down; s.el.classList.toggle('down', down); }
    }
    for (const tm of [100, 200]) {
      setText(`k${tm}`, String(countAt(R.score.kills[tm], t)));
      setText(`g${tm}`, fmtK(goldAt(R, tm, t)));
      const tw = countAt(R.score.towers[tm], t), dr = countAt(R.score.dragons[tm], t);
      setText(`t${tm}`, `${tw} ${tw === 1 ? 'torre' : 'torres'}`);
      setText(`d${tm}`, `${dr} ${dr === 1 ? 'dragón' : 'dragones'}`);
    }
    const clock = fmtDur(t);
    setText('clock', clock); setText('time', clock);
    if (!fromRange) range.value = String(t);
    range.setAttribute('aria-valuetext', `${clock} de ${fmtDur(R.dur)}`);
    fill.style.transform = `scaleX(${(t / R.dur).toFixed(4)})`;
    chart?.setCursor(t / 60);
    // event list: past events normal, future dimmed, the latest one marked and kept in view
    const cur = upper(evTimes, t) - 1;
    if (cur !== S.cur) {
      const lo = Math.min(cur, S.cur), hi = Math.max(cur, S.cur);
      for (let i = Math.max(0, lo); i <= hi && i < liEls.length; i++) liEls[i].classList.toggle('fut', i > cur);
      liEls[S.cur]?.classList.remove('now');
      liEls[cur]?.classList.add('now');
      S.cur = cur;
      if (Date.now() - S.userScroll > 4000) {
        let li = null; // the latest visible one (plates can be hidden)
        for (let i = Math.min(cur, liEls.length - 1); i >= 0 && !li; i--) if (liEls[i].offsetParent) li = liEls[i];
        list.scrollTop = li ? li.offsetTop - list.clientHeight / 2 + li.offsetHeight / 2 : 0;
      }
    }
  }

  function writeUrl(force) {
    memo.t = S.t;
    const nowMs = performance.now();
    if (!force && nowMs - S.urlAt < 1500) return;
    S.urlAt = nowMs;
    opts.onTime?.(Math.floor(S.t));
  }

  function tick(now) {
    if (!S.playing) return;
    const dt = Math.min(0.25, Math.max(0, (now - S.last) / 1000)); // a background tab does not jump ahead
    S.last = now;
    S.t = Math.min(R.dur, S.t + dt * memo.speed);
    paint();
    writeUrl(false);
    if (S.t >= R.dur) { setPlaying(false); return; }
    S.raf = requestAnimationFrame(tick);
  }

  function setPlaying(on) {
    if (on && S.t >= R.dur - 0.5) S.t = 0;
    S.playing = on;
    play.innerHTML = on ? pauseIcon : playIcon;
    play.setAttribute('aria-label', on ? 'Pausar' : 'Reproducir');
    play.classList.toggle('on', on);
    cancelAnimationFrame(S.raf);
    if (on) { S.last = performance.now(); S.raf = requestAnimationFrame(tick); } else { paint(); writeUrl(true); }
  }

  function seek(t, fromRange = false) {
    S.t = Math.min(R.dur, Math.max(0, t));
    paint(fromRange);
    writeUrl(!S.playing && !fromRange);
  }

  play.addEventListener('click', () => setPlaying(!S.playing));
  range.addEventListener('input', () => seek(Number(range.value), true));
  range.addEventListener('change', () => writeUrl(true));
  range.addEventListener('keydown', e => {
    const jump = { ArrowRight: 10, ArrowUp: 10, ArrowLeft: -10, ArrowDown: -10, PageUp: 60, PageDown: -60 }[e.key];
    if (jump != null) { e.preventDefault(); seek(S.t + jump); }
    else if (e.key === 'Home') { e.preventDefault(); seek(0); }
    else if (e.key === 'End') { e.preventDefault(); seek(R.dur); }
    else if (e.key === ' ' || e.key === 'k') { e.preventDefault(); setPlaying(!S.playing); }
  });
  q('.rp-speeds').addEventListener('click', e => {
    const b = e.target.closest('[data-speed]');
    if (!b) return;
    memo.speed = Number(b.dataset.speed);
    q('.rp-speeds').querySelectorAll('.seg').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
    paint();
  });
  list.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) { S.userScroll = 0; seek(Number(b.dataset.t)); } });
  for (const ev of ['wheel', 'touchstart']) list.addEventListener(ev, () => { S.userScroll = Date.now(); }, { passive: true });
  q('.rp-plates')?.addEventListener('click', e => { // only when the game has plates to show
    memo.plates = !memo.plates;
    e.currentTarget.setAttribute('aria-pressed', memo.plates);
    q('.rp').classList.toggle('with-plates', memo.plates);
    S.cur = -2; paint();
  });

  paint();
  if (S.t > 0) opts.onTime?.(Math.floor(S.t)); // coming back from another tab: the link keeps the moment
  if (memo.playing) setPlaying(true); // a repaint of the page (Data Dragon arriving) does not stop playback
  return {
    model: R,
    get t() { return S.t; },
    seek,
    setPlaying,
    destroy(keepPlaying = false) { memo.playing = keepPlaying && S.playing; S.playing = false; cancelAnimationFrame(S.raf); memo.t = S.t; chart?.destroy(); },
  };
}

