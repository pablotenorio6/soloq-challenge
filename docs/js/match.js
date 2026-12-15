// Match page (#/partida/<id>): matches/<id>.json (the game as downloaded) plus derived/<id>.json
// (lane diffs, shares, score, MVP/ACE). Tabs: Resumen · Estadísticas · Gráficas · Reproductor;
// the tab lives in the hash query (?tab=…) so a link opens it directly; the replay also keeps its
// second there (?tab=reproductor&t=843; ?tab=replay works too). The timeline is only downloaded
// when the charts or the replay tab is opened.
import {
  esc, store, DEMO, POS_ES, fmtInt, fmtDur, matchData, playerByKey, playerHref, loadJson, avatar,
  stateReady, matchFilesReady, noMatchDataError, NO_MATCH_DATA, replaceHash, champLink, roleLink, loadingHtml,
} from './shared.js';
import { TZ } from './stats.js';
import {
  loadSets, champImg, champName, champByKey, itemImg, spellImg, runeImg, runeName,
} from './ddragon.js';
import { lineChart, barHtml } from './charts.js';
import { mountReplay } from './replay.js';
import { DD_WAIT_MS } from './matches.js';
import { keepUi } from './keep.js';

const TABS = [
  { id: 'resumen', label: 'Resumen' },
  { id: 'estadisticas', label: 'Estadísticas' },
  { id: 'graficas', label: 'Gráficas' },
  { id: 'reproductor', label: 'Reproductor' },
];
const SIDE = { 100: { name: 'Equipo azul', color: 'var(--side-blue)', cls: 'blue' }, 200: { name: 'Equipo rojo', color: 'var(--side-red)', cls: 'red' } };
const fmtWhen = new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: TZ });
const fmtK = n => (Math.abs(n) >= 1000 ? `${(n / 1000).toFixed(1).replace('.', ',')} k` : String(Math.round(n)));
const signed = (n, fmt = String) => (n == null ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : '±'}${fmt(Math.abs(n))}`);
const pct = x => (x == null ? '—' : `${Math.round(x * 100)}%`);
const dec = (x, n = 1) => (x == null ? '—' : x.toFixed(n).replace('.', ','));

// page state (one match at a time)
const st = { id: null, tab: 'resumen', data: null, error: null, rendered: false, timeline: undefined, charts: [], metric: 'gold', focus: null };

/* ---------- model ---------- */
// The lane duel of a challenge player: rival champion and the gold and CS gaps at 10 and 15, each one
// a labelled figure in whole units (no «k» next to plain numbers, no dots that can end a line).
function laneLine(M, p) {
  const opp = p.d.opponentId != null ? M.byId.get(p.d.opponentId) : null;
  if (!opp) return '';
  const at = (t, k) => p.d[`at${t}`]?.[k];
  const gold15 = at(15, 'gold');
  const verdict = gold15 == null ? '' : gold15 >= 1500 ? 'Le pasó por encima' : gold15 >= 400 ? 'Ganó la línea' : gold15 > -400 ? 'Línea igualada' : gold15 > -1500 ? 'Perdió la línea' : 'Le destrozaron';
  const figs = [['Oro al 10', at(10, 'gold')], ['Oro al 15', gold15], ['CS al 15', at(15, 'cs')]]
    .filter(([, v]) => v != null)
    .map(([l, v]) => `<span class="mh-lf ${v > 0 ? 'up' : v < 0 ? 'down' : ''}"><small>${l}</small><b>${signed(Math.round(v), x => fmtInt.format(x))}</b></span>`).join('');
  return `<div class="mh-lane">
      <span class="mh-lane-vs">contra ${champImg(opp.championName, 'champ sm', 22)} <b>${esc(champName(opp.championName))}</b> <span class="muted">(${esc(opp.game)})</span></span>
      ${figs ? `<span class="mh-lane-figs">${figs}</span>` : ''}
      ${verdict ? `<b class="mh-lane-verdict">${verdict}</b>` : ''}
    </div>`;
}

// Team order on the page: the challenge player's team first (blue first when they face each other).
function teamOrder(M) {
  const ourSides = new Set(M.ours.map(p => p.teamId));
  const first = ourSides.size === 1 ? [...ourSides][0] : 100;
  return [...M.teams].sort((a, b) => (a.teamId === first ? 0 : 1) - (b.teamId === first ? 0 : 1) || a.teamId - b.teamId);
}

// Joins match and derived into one object per participant, with the challenge player (if any).
export function buildModel(m, d, shift = 0) {
  const der = new Map((d?.participants || []).map(x => [x.participantId, x]));
  const parts = (m.participants || []).map(p => {
    const me = p.key ? playerByKey(p.key) : null;
    const [game, tag] = String(p.riotId || '').split('#');
    return {
      ...p, d: der.get(p.participantId) || {}, me, game: game || p.riotId || '?', tagLine: tag || '',
      cs: (p.totalMinionsKilled || 0) + (p.neutralMinionsKilled || 0),
    };
  });
  const byId = new Map(parts.map(p => [p.participantId, p]));
  const teams = (m.teams || []).map(t => {
    const ps = parts.filter(p => p.teamId === t.teamId);
    return {
      ...t, side: SIDE[t.teamId] || SIDE[100], players: ps,
      kills: ps.reduce((s, p) => s + (p.kills || 0), 0),
      gold: ps.reduce((s, p) => s + (p.goldEarned || 0), 0),
    };
  });
  const ours = parts.filter(p => p.me);
  return {
    m, d, parts, byId, teams, ours,
    end: (m.end || 0) + shift,
    mins: (m.duration || 0) / 60,
    mvp: d?.mvp != null ? byId.get(d.mvp) : null,
    ace: d?.ace != null ? byId.get(d.ace) : null,
    maxDamage: Math.max(1, ...parts.map(p => p.totalDamageDealtToChampions || 0)),
  };
}

const whoName = p => (p.me ? p.me.name : p.game);
function nameHtml(p, withTag = false) {
  if (p.me) return `<a class="pl-me" href="${playerHref(p.me)}" style="--c:${p.me.color}">${esc(p.me.name)}</a>`;
  return `<span class="pl-name" title="${esc(p.riotId)}">${esc(p.game)}${withTag && p.tagLine ? `<small>#${esc(p.tagLine)}</small>` : ''}</span>`;
}
function badge(M, p) {
  if (M.mvp === p) return '<span class="badge mvp" title="Mejor nota del equipo ganador">MVP</span>';
  if (M.ace === p) return '<span class="badge ace" title="Mejor nota del equipo perdedor">ACE</span>';
  return '';
}
const scoreHtml = p => (p.d.score != null ? `<a class="score score-link" href="#/nota" title="Nota de la partida (0-10): cómo se calcula">${dec(p.d.score)}</a>` : '<span class="score muted">—</span>');

/* ---------- header ---------- */
function headHtml(M) {
  const { m, ours } = M;
  const sides = new Set(ours.map(p => p.teamId));
  let title;
  if (m.remake) title = '<span class="mh-res remake">Remake</span>';
  else if (sides.size === 1) {
    const win = ours[0].win;
    title = `<span class="mh-res ${win ? 'win' : 'loss'}">${win ? 'Victoria' : 'Derrota'}</span>`;
  } else if (sides.size === 2) {
    const w = ours.filter(p => p.win).map(whoName).join(' y ');
    title = `<span class="mh-res">Gana ${esc(w)}</span>`;
  } else title = '<span class="mh-res">Partida</span>';
  const patch = String(m.gameVersion || '').split('.').slice(0, 2).join('.');
  const meta = [fmtWhen.format(M.end), `${fmtDur(m.duration || 0)} min`, 'SoloQ', patch ? `parche ${patch}` : ''].filter(Boolean);
  const cards = ours.map(p => {
    const rel = ours.filter(q => q !== p).map(q => `${q.teamId === p.teamId ? 'con' : 'contra'} ${nameHtml(q)}`).join(', ');
    return `<div class="mh-card ${m.remake ? 'remake' : p.win ? 'win' : 'loss'}">
      ${champImg(p.championName, 'champ')}
      <div class="mh-card-main">
        <span class="mh-card-name"><a class="plink av-link" href="${playerHref(p.me)}" style="--c:${p.me.color}" tabindex="-1" aria-hidden="true">${avatar(p.me, 'sm')}</a>${nameHtml(p)}</span>
        <span class="mh-card-sub">${champLink(p.championName, p.me.key)} · ${roleLink(p.teamPosition, p.me.key)} · ${p.kills}/${p.deaths}/${p.assists}${rel ? ` · ${rel}` : ''}</span>
      </div>
      <div class="mh-card-score">${scoreHtml(p)}${badge(M, p)}</div>
      ${laneLine(M, p)}
    </div>`;
  }).join('');
  const star = (p, lbl) => (p ? `<span><span class="badge ${lbl.toLowerCase()}">${lbl}</span> <b>${nameHtml(p)}</b> (${champLink(p.championName, p.me?.key || '')}${p.d.score != null ? `, ${dec(p.d.score)}` : ''})</span>` : '');
  return `<div class="mh">
    <p class="mh-back"><a href="#/partidas">Volver al historial</a></p>
    <h2 class="mh-title">${title}</h2>
    <p class="mh-meta">${meta.map(esc).join(' · ')}</p>
    ${cards ? `<div class="mh-cards">${cards}</div>` : ''}
    ${M.mvp || M.ace ? `<p class="mh-stars">${star(M.mvp, 'MVP')}${star(M.ace, 'ACE')}</p>` : ''}
  </div>`;
}

/* ---------- Resumen ---------- */
const OBJ = [
  ['dragon', 'Dragones'], ['baron', 'Barones'], ['riftHerald', 'Heraldo'], ['horde', 'Larvas'],
  ['tower', 'Torres'], ['inhibitor', 'Inhibidores'],
];
function teamHtml(M, t) {
  const o = t.objectives || {};
  const objs = OBJ.filter(([k]) => o[k]).map(([k, l]) => `<span class="obj"><b>${o[k].kills || 0}</b> ${l}${o[k].first ? '<i title="Primero de la partida">1.º</i>' : ''}</span>`).join('');
  const bans = (t.bans || []).filter(b => b.championId > 0).map(b => {
    const c = champByKey(b.championId);
    return c ? champImg(c.id, 'ban', 24) : '';
  }).join('');
  const res = M.m.remake ? 'Remake' : t.win ? 'Victoria' : 'Derrota';
  const rows = t.players.map(p => playerRow(M, p)).join('');
  return `<section class="team ${t.side.cls}" aria-label="${esc(t.side.name)}">
    <header class="team-head">
      <h3><span class="side-dot"></span>${esc(t.side.name)} <span class="team-res ${M.m.remake ? 'remake' : t.win ? 'win' : 'loss'}">${res}</span></h3>
      <span class="team-tot"><b>${t.kills}</b> kills · <b>${fmtK(t.gold)}</b> oro</span>
    </header>
    <div class="team-objs">${objs || '<span class="muted">Sin objetivos</span>'}${bans ? `<span class="bans" title="Campeones vetados"><small>Vetos</small>${bans}</span>` : ''}</div>
    <div class="prow prow-h" aria-hidden="true"><span class="c-champ"></span><span class="c-name">Jugador</span><span class="c-kda">KDA</span><span class="c-dmg">Daño a campeones</span><span class="c-cs">CS</span><span class="c-gold">Oro</span><span class="c-vis">Visión</span><span class="c-items">Objetos</span><span class="c-score">Nota</span></div>
    ${rows}
  </section>`;
}

function playerRow(M, p) {
  const sel = p.perks?.selections || [];
  const keystone = sel[0]?.[0], second = p.perks?.styles?.[1];
  const items = (p.items || []).slice(0, 6).map(id => itemImg(id)).join('') + `<span class="trinket">${itemImg((p.items || [])[6])}</span>`;
  const kda = (p.kills + p.assists) / Math.max(1, p.deaths);
  const dmg = p.totalDamageDealtToChampions || 0;
  return `<div class="prow${p.me ? ' is-me' : ''}"${p.me ? ` style="--c:${p.me.color}"` : ''}>
    <span class="c-champ"><span class="champ-lvl">${champImg(p.championName, 'champ', 40)}<i>${p.champLevel ?? ''}</i></span>
      <span class="loadout"><span>${spellImg(p.summoner1Id)}${spellImg(p.summoner2Id)}</span><span>${runeImg(keystone)}${runeImg(second, 'ico rune2')}</span></span></span>
    <span class="c-name">${nameHtml(p, true)}<small>${champLink(p.championName, p.me?.key || '')}${POS_ES[p.teamPosition] ? ` · ${roleLink(p.teamPosition, p.me?.key || '')}` : ''}${keystone && runeName(keystone) ? `<span class="hide-sm"> · ${esc(runeName(keystone))}</span>` : ''}</small></span>
    <span class="c-kda"><b>${p.kills}/${p.deaths}/${p.assists}</b><small>${dec(kda, 1)} KDA${p.d.kp != null ? ` · ${pct(p.d.kp)} KP` : ''}</small></span>
    <span class="c-dmg">${barHtml(dmg, M.maxDamage, 'var(--side)', `${fmtInt.format(dmg)} de daño`)}<small>${fmtInt.format(dmg)}</small></span>
    <span class="c-cs"><b>${p.cs}</b><small>${M.mins ? dec(p.cs / M.mins) : '0'}/min</small></span>
    <span class="c-gold"><b>${fmtK(p.goldEarned || 0)}</b><small>oro</small></span>
    <span class="c-vis"><b>${p.visionScore ?? '—'}</b><small>visión</small></span>
    <span class="c-items">${items}</span>
    <span class="c-score">${scoreHtml(p)}${badge(M, p)}</span>
  </div>`;
}

// The game's own awards among the ten: who did the most of each thing (ties: the first in Riot order).
const pingSum = p => (p.pings ? Object.values(p.pings).reduce((a, b) => a + b, 0) : null);
const AWARDS = [
  { emoji: '💥', l: 'Más daño', v: p => p.totalDamageDealtToChampions, f: v => fmtInt.format(v) },
  { emoji: '💰', l: 'Más oro', v: p => p.goldEarned, f: v => fmtInt.format(v) },
  { emoji: '🌾', l: 'Más CS', v: p => (p.totalMinionsKilled || 0) + (p.neutralMinionsKilled || 0), f: v => v },
  { emoji: '🔦', l: 'Más visión', v: p => p.visionScore, f: v => v },
  { emoji: '🛡️', l: 'Más daño recibido', v: p => p.totalDamageTaken, f: v => fmtInt.format(v) },
  { emoji: '⛓️', l: 'Más control', v: p => p.timeCCingOthers, f: v => `${v} s` },
  { emoji: '🍼', l: 'Más cura y escudo a aliados', v: p => (p.totalHealsOnTeammates || 0) + (p.totalDamageShieldedOnTeammates || 0), f: v => fmtInt.format(v) },
  { emoji: '💀', l: 'Más muertes', v: p => p.deaths, f: v => v },
  { emoji: '👻', l: 'Más tiempo muerto', v: p => p.totalTimeSpentDead, f: v => fmtDur(v) },
  { emoji: '📣', l: 'Más pings', v: pingSum, f: v => v },
  { emoji: '🤬', l: 'Más «?» a su equipo', v: p => (p.pings ? p.pings.enemyMissingPings || 0 : null), f: v => v },
];
function awardsHtml(M) {
  const items = AWARDS.map(a => {
    const vals = M.parts.map(p => ({ p, v: a.v(p) })).filter(x => x.v != null && Number.isFinite(x.v) && x.v > 0);
    if (!vals.length) return '';
    const top = vals.reduce((b, x) => (x.v > b.v ? x : b));
    const side = SIDE[top.p.teamId] || SIDE[100];
    return `<li class="${side.cls}${top.p.me ? ' is-me' : ''}"${top.p.me ? ` style="--c:${top.p.me.color}"` : ''}><span aria-hidden="true">${a.emoji}</span>
      <span><small>${esc(a.l)}</small>${champImg(top.p.championName, 'champ sm', 22)}${nameHtml(top.p)} <b>${esc(String(a.f(top.v)))}</b> <i class="side-dot" style="--side:${side.color}" title="${esc(side.name)}"></i></span></li>`;
  }).join('');
  return items ? `<h3 class="cmp-sub mt-awards">Premios de la partida</h3><ul class="mt-awards-list">${items}</ul>` : '';
}

function summaryHtml(M) {
  return `<div class="teams">${teamOrder(M).map(t => teamHtml(M, t)).join('')}</div>
    ${awardsHtml(M)}
    <p class="hint note">Nota de 0 a 10: compara a cada jugador con los otros nueve en lo que más pesa para su rol. MVP es la mejor nota del equipo ganador y ACE la del perdedor. <a href="#/nota">Cómo se calcula la nota</a></p>`;
}

/* ---------- Estadísticas ---------- */
const chal = k => p => p.challenges?.[k];
const ping = k => p => (p.pings ? p.pings[k] || 0 : null);
const COLS = [
  { g: 'General', l: 'Nota', v: p => p.d.score, f: v => dec(v) },
  { g: 'General', l: 'K/D/A', v: p => p.kills, f: (v, p) => `${p.kills}/${p.deaths}/${p.assists}` },
  { g: 'General', l: 'KDA', v: p => (p.kills + p.assists) / Math.max(1, p.deaths), f: v => dec(v, 2) },
  { g: 'General', l: 'Particip. kills', v: p => p.d.kp, f: pct, t: 'Kills del equipo en las que participó' },
  { g: 'Daño', l: 'Cuota de daño', v: p => p.d.damageShare, f: pct, t: 'Parte del daño a campeones de su equipo' },
  { g: 'Daño', l: 'Daño/min', v: p => p.d.dpm, f: v => fmtInt.format(Math.round(v)) },
  { g: 'Daño', l: 'Cuota recibido', v: p => p.d.damageTakenShare, f: pct, t: 'Parte del daño recibido por su equipo' },
  { g: 'Daño', l: 'Mitigado', v: p => p.damageSelfMitigated, f: v => fmtInt.format(v) },
  { g: 'Daño', l: 'A edificios', v: p => p.damageDealtToBuildings, f: v => fmtInt.format(v) },
  { g: 'Línea', l: 'Rival', v: p => p.d.opponentId, f: (v, p, M) => { const o = M.byId.get(v); return o ? esc(champName(o.championName)) : '—'; }, raw: true, t: 'Rival directo de línea' },
  { g: 'Línea', l: 'Oro ±10', v: p => p.d.at10?.gold, f: v => signed(v, fmtInt.format), diff: true, t: 'Diferencia de oro con su rival al minuto 10' },
  { g: 'Línea', l: 'CS ±10', v: p => p.d.at10?.cs, f: v => signed(v), diff: true },
  { g: 'Línea', l: 'XP ±10', v: p => p.d.at10?.xp, f: v => signed(v, fmtInt.format), diff: true },
  { g: 'Línea', l: 'Oro ±15', v: p => p.d.at15?.gold, f: v => signed(v, fmtInt.format), diff: true, t: 'Diferencia de oro con su rival al minuto 15' },
  { g: 'Línea', l: 'CS ±15', v: p => p.d.at15?.cs, f: v => signed(v), diff: true },
  { g: 'Línea', l: 'XP ±15', v: p => p.d.at15?.xp, f: v => signed(v, fmtInt.format), diff: true },
  { g: 'Línea', l: 'CS al 10', v: p => p.d.csAt10, f: v => v },
  { g: 'Línea', l: 'Máx. ventaja CS', v: p => p.d.maxCsLead, f: v => v },
  { g: 'Línea', l: 'Muertes antes del 10', v: p => p.d.deathsBefore10, f: v => v },
  { g: 'Línea', l: 'Placas', v: chal('turretPlatesTaken'), f: v => v },
  { g: 'Economía', l: 'Oro/min', v: p => p.d.gpm, f: v => fmtInt.format(Math.round(v)) },
  { g: 'Economía', l: 'CS/min', v: p => p.d.cspm, f: v => dec(v) },
  { g: 'Economía', l: 'Oro gastado', v: p => p.goldSpent, f: v => fmtInt.format(v) },
  { g: 'Visión', l: 'Visión/min', v: p => p.d.vpm, f: v => dec(v, 2) },
  { g: 'Visión', l: 'Wards', v: p => p.wardsPlaced, f: v => v, t: 'Wards colocados' },
  { g: 'Visión', l: 'Destruidos', v: p => p.wardsKilled, f: v => v, t: 'Wards enemigos destruidos' },
  { g: 'Visión', l: 'De control', v: p => p.detectorWardsPlaced ?? p.challenges?.controlWardsPlaced, f: v => v, t: 'Wards de control colocados' },
  { g: 'Objetivos', l: 'Particip. objetivos', v: p => p.d.objectiveShare, f: pct, t: 'Dragones, barones, heraldos, larvas y Atakhan de su equipo en los que participó' },
  { g: 'Objetivos', l: 'Dragones', v: p => p.d.objectives?.dragon ?? 0, f: v => v },
  { g: 'Objetivos', l: 'Barones', v: p => p.d.objectives?.baron ?? 0, f: v => v },
  { g: 'Objetivos', l: 'Torres', v: p => p.turretTakedowns, f: v => v, t: 'Torres en las que participó' },
  { g: 'Combate', l: 'En solitario', v: chal('soloKills'), f: v => v, t: 'Kills en solitario' },
  { g: 'Combate', l: 'Mayor racha', v: p => p.largestKillingSpree, f: v => v },
  { g: 'Combate', l: 'Multikill', v: p => p.largestMultiKill, f: v => v, t: 'Mayor multikill (2 = doble…)' },
  { g: 'Combate', l: 'Control (s)', v: p => p.timeCCingOthers, f: v => v, t: 'Segundos de control aplicado a rivales' },
  { g: 'Combate', l: 'Curación aliados', v: p => p.totalHealsOnTeammates, f: v => fmtInt.format(v) },
  { g: 'Combate', l: 'Escudos aliados', v: p => p.totalDamageShieldedOnTeammates, f: v => fmtInt.format(v) },
  { g: 'Combate', l: 'Tiempo muerto', v: p => p.totalTimeSpentDead, f: v => fmtDur(v) },
  { g: 'Mecánica', l: 'Habilidades acertadas', v: chal('skillshotsHit'), f: v => v },
  { g: 'Mecánica', l: 'Esquivadas', v: chal('skillshotsDodged'), f: v => v, t: 'Habilidades esquivadas' },
  { g: 'Pings', l: 'Total', v: p => (p.pings ? Object.values(p.pings).reduce((a, b) => a + b, 0) : null), f: v => v, t: 'Todos los pings que hizo' },
  { g: 'Pings', l: '«?»', v: ping('enemyMissingPings'), f: v => v, t: 'Enemigo desaparecido: el «?» que se echa a los compañeros' },
  { g: 'Pings', l: 'Ayuda', v: ping('assistMePings'), f: v => v, t: 'Pidiendo ayuda' },
  { g: 'Pings', l: 'Atrás', v: p => (p.pings ? (p.pings.retreatPings || 0) + (p.pings.getBackPings || 0) : null), f: v => v, t: 'Retirada y «vuelve atrás»' },
  { g: 'Pings', l: 'Peligro', v: ping('dangerPings'), f: v => v },
  { g: 'Pings', l: 'All in', v: ping('allInPings'), f: v => v, t: 'A por todas' },
  { g: 'Pings', l: 'En camino', v: ping('onMyWayPings'), f: v => v },
  { g: 'Pings', l: 'Mando', v: ping('commandPings'), f: v => v, t: 'Pings de mando (el de alt + clic sobre algo)' },
  { g: 'Pings', l: 'Visión', v: p => (p.pings ? (p.pings.enemyVisionPings || 0) + (p.pings.needVisionPings || 0) + (p.pings.visionClearedPings || 0) : null), f: v => v, t: 'Ward enemigo, falta visión y zona limpia' },
];

// 49 columns never fit a screen: the table shows one family of columns at a time (all of them only
// on request, then it scrolls sideways with a fade on the edge that still hides columns).
const STAT_VIEWS = [
  { id: 'general', label: 'General', groups: ['General', 'Daño'] },
  { id: 'linea', label: 'Línea', groups: ['Línea'] },
  { id: 'recursos', label: 'Oro y objetivos', groups: ['Economía', 'Visión', 'Objetivos'] },
  { id: 'combate', label: 'Combate', groups: ['Combate', 'Mecánica'] },
  { id: 'pings', label: 'Pings', groups: ['Pings'] },
  { id: 'todas', label: 'Todas', groups: null },
];
const statView = id => STAT_VIEWS.find(v => v.id === id) || STAT_VIEWS[0];

function statsHtml(M) {
  const view = statView(st.statView);
  const cols = view.groups ? COLS.filter(c => view.groups.includes(c.g)) : COLS;
  const groups = [];
  for (const c of cols) { const last = groups[groups.length - 1]; if (last && last.g === c.g) last.n++; else groups.push({ g: c.g, n: 1 }); }
  const head1 = groups.length > 1 ? `<tr class="grp"><th class="stick"></th>${groups.map(g => `<th colspan="${g.n}">${esc(g.g)}</th>`).join('')}</tr>` : '';
  const head2 = `<tr><th class="stick">Jugador</th>${cols.map(c => `<th class="r"${c.t ? ` title="${esc(c.t)}"` : ''}>${esc(c.l)}</th>`).join('')}</tr>`;
  const body = teamOrder(M).map(t => {
    const head = `<tr class="team-row ${t.side.cls}"><th class="stick" colspan="1"><span class="side-dot"></span>${esc(t.side.name)}</th><td colspan="${cols.length}"></td></tr>`;
    const rows = t.players.map(p => `<tr class="${p.me ? 'is-me' : ''}"${p.me ? ` style="--c:${p.me.color}"` : ''}>
      <th class="stick"><span class="st-who">${champImg(p.championName, 'champ', 28)}${nameHtml(p)}</span></th>
      ${cols.map(c => {
        const v = c.v(p);
        const txt = v == null ? '—' : c.raw ? c.f(v, p, M) : esc(c.f(v, p, M));
        const cls = (c.diff && v != null ? (v > 0 ? ' up' : v < 0 ? ' down' : '') : '') + (c === COLS[0] ? ' st-score' : '');
        return `<td class="r${cls}">${txt}</td>`;
      }).join('')}
    </tr>`).join('');
    return head + rows;
  }).join('');
  const segs = STAT_VIEWS.map(v => `<button type="button" class="seg${v === view ? ' on' : ''}" data-view="${v.id}" aria-pressed="${v === view}">${esc(v.label)}${v.groups ? '' : ` <small>${COLS.length}</small>`}</button>`).join('');
  const hasDiff = cols.some(c => c.diff);
  return `<div class="st-bar"><div class="segs st-views" role="group" aria-label="Columnas de la tabla">${segs}</div>
      <p class="hint st-swipe" aria-hidden="true">Desliza la tabla para ver más columnas</p></div>
    <div class="st-wrap"><div class="table-scroll st-scroll" tabindex="0" aria-label="Estadísticas de los diez jugadores: ${esc(view.label.toLowerCase())}"><table class="board st-table${view.groups ? ' fit' : ''}">${`<thead>${head1}${head2}</thead>`}<tbody>${body}</tbody></table></div></div>
    ${hasDiff ? '<p class="hint note">± = diferencia con su rival directo de línea en ese minuto (en verde si iba por delante). Sin línea de tiempo guardada no hay diferencias.</p>' : ''}`;
}

// The fade on each edge says there are columns hidden on that side; the swipe hint shows only then.
function wireStats(panel) {
  const box = panel.querySelector('.st-scroll'), wrap = panel.querySelector('.st-wrap');
  if (!box || !wrap) return;
  const sync = () => {
    const over = box.scrollWidth - box.clientWidth > 2;
    wrap.classList.toggle('fade-r', over && box.scrollLeft < box.scrollWidth - box.clientWidth - 2);
    wrap.classList.toggle('fade-l', over && box.scrollLeft > 2);
    panel.querySelector('.st-bar')?.classList.toggle('scrolls', over);
  };
  box.addEventListener('scroll', sync, { passive: true });
  if (st.ro) st.ro.disconnect();
  st.ro = new ResizeObserver(sync);
  st.ro.observe(box);
  sync();
}

/* ---------- Gráficas ---------- */
const METRICS = {
  gold: { label: 'Oro', idx: ['totalGold'], fmt: v => fmtK(v) },
  xp: { label: 'Experiencia', idx: ['xp'], fmt: v => fmtK(v) },
  cs: { label: 'CS', idx: ['minionsKilled', 'jungleMinionsKilled'], fmt: v => String(Math.round(v)) },
};

// Pure: per-participant series of one metric from the trimmed timeline, x in minutes.
export function seriesOf(tl, fields) {
  const idx = fields.map(f => tl.frameFields.indexOf(f));
  const out = new Map(tl.participantIds.map(pid => [pid, []]));
  tl.frames.forEach((frame, i) => {
    if (!frame) return;
    const x = (tl.frameTimes?.[i] ?? i * (tl.frameInterval || 60000)) / 60000;
    tl.participantIds.forEach((pid, j) => {
      const row = frame[j];
      if (!row) return;
      out.get(pid).push([Math.round(x * 100) / 100, idx.reduce((s, k) => s + (k >= 0 ? Number(row[k]) || 0 : 0), 0)]);
    });
  });
  return out;
}

// Pure: team gold difference per minute, from the point of view of `team` (100 or 200).
export function goldDiff(tl, teamOf, team) {
  const gold = seriesOf(tl, ['totalGold']);
  const pids = [...gold.keys()];
  const n = Math.min(...pids.map(pid => gold.get(pid).length));
  const pts = [];
  for (let i = 0; i < n; i++) {
    let diff = 0;
    for (const pid of pids) diff += (teamOf(pid) === team ? 1 : -1) * gold.get(pid)[i][1];
    pts.push([gold.get(pids[0])[i][0], diff]);
  }
  return pts;
}

// Line colours: a challenge player in their own colour, anyone else (and a team total) in neutral ink,
// so the side colours never compete with the player colours on the same chart.
const NEUTRAL = 'var(--fg)';
const lineColor = p => (p.me ? p.me.color : NEUTRAL);

function chartsHtml(M) {
  if (M.m.remake) return '<p class="empty">Es un remake: no hay gráficas.</p>';
  if (st.timeline === undefined) return '<p class="empty">Cargando la línea de tiempo…</p>';
  if (st.timeline === null) return '<p class="empty">Esta partida no tiene línea de tiempo guardada, así que no hay gráficas.</p>';
  const focus = M.byId.get(st.focus) || M.ours[0] || M.parts[0];
  const opp = M.byId.get(focus.d.opponentId);
  const team = (M.ours[0] || M.parts[0]).teamId;
  const who = M.ours.filter(p => p.teamId === team).map(p => nameHtml(p)).join(' y ');
  const pick = [...M.teams].sort((a, b) => a.teamId - b.teamId).map(t => `<div class="pick-team ${t.side.cls}">${t.players.map(p =>
    `<button type="button" class="pick${p === focus ? ' on' : ''}" data-pid="${p.participantId}" aria-pressed="${p === focus}" title="${esc(`${whoName(p)} · ${champName(p.championName)}`)}">${champImg(p.championName, 'champ', 32)}<span>${esc(whoName(p))}</span></button>`).join('')}</div>`).join('');
  const seg = Object.entries(METRICS).map(([k, x]) => `<button type="button" class="seg${k === st.metric ? ' on' : ''}" data-metric="${k}" aria-pressed="${k === st.metric}">${x.label}</button>`).join('');
  return `<section class="chart-block" aria-labelledby="gd-h">
      <div class="block-head"><h3 id="gd-h">Ventaja de oro${who ? ` del equipo de ${who}` : ''}</h3>
        <p class="hint">Oro total de su equipo menos el del rival, minuto a minuto. Por encima de la línea, van por delante.</p></div>
      <div class="chart" id="ch-gold"></div>
    </section>
    <section class="chart-block" aria-labelledby="pl-h">
      <div class="block-head"><h3 id="pl-h">${esc(METRICS[st.metric].label)} por jugador</h3>
        <div class="segs" role="group" aria-label="Métrica">${seg}</div></div>
      <div class="picks" role="group" aria-label="Jugador destacado">${pick}</div>
      <div class="legend ch-legend">
        <span class="legend-item" style="--c:${lineColor(focus)}"><i></i>${esc(whoName(focus))} (${esc(champName(focus.championName))})</span>
        ${opp ? `<span class="legend-item" style="--c:${lineColor(opp)}"><i class="dash"></i>Rival: ${esc(whoName(opp))} (${esc(champName(opp.championName))})</span>` : ''}
        <span class="legend-item" style="--c:var(--muted)"><i class="thin"></i>Resto</span>
      </div>
      <div class="chart" id="ch-player"></div>
    </section>`;
}

function drawCharts(root, M) {
  destroyCharts();
  const tl = st.timeline;
  if (!tl || M.m.remake) return;
  const team = (M.ours[0] || M.parts[0]).teamId;
  const other = team === 100 ? 200 : 100;
  const teamOf = pid => M.byId.get(pid)?.teamId;
  const gd = goldDiff(tl, teamOf, team);
  const goldBox = root.querySelector('#ch-gold');
  if (goldBox) {
    st.charts.push(lineChart(goldBox, {
      series: [{ id: 'gd', name: 'Ventaja', color: NEUTRAL, points: gd }],
      diverging: { pos: NEUTRAL, neg: 'var(--muted)', posLabel: `${SIDE[team].name} por delante`, negLabel: `${SIDE[other].name} por delante` },
      x: { fmt: v => `${Math.round(v)}′` },
      y: { fmt: v => signed(v, fmtK), zero: true },
      label: 'Ventaja de oro del equipo por minuto',
      tip: (x, rows) => `<div class="tip-date">Minuto ${Math.round(x)}</div><div class="tip-row">${Math.round(rows[0].y) === 0 ? '<span>Igualados en oro</span>'
        : `<span>${esc(SIDE[rows[0].y > 0 ? team : other].name)} por delante</span><span>${fmtInt.format(Math.round(Math.abs(rows[0].y)))} de oro</span>`}</div>`,
    }));
  }
  const box = root.querySelector('#ch-player');
  if (box) {
    const metric = METRICS[st.metric];
    const series = seriesOf(tl, metric.idx);
    const focus = M.byId.get(st.focus) || M.ours[0] || M.parts[0];
    const opp = M.byId.get(focus.d.opponentId);
    st.charts.push(lineChart(box, {
      series: M.parts.map(p => ({
        id: p.participantId,
        name: `${whoName(p)} (${champName(p.championName)})`,
        color: p === focus || p === opp ? lineColor(p) : 'var(--muted)',
        emphasis: p === focus, muted: p !== focus && p !== opp, dash: p === opp,
        points: series.get(p.participantId) || [],
      })),
      x: { fmt: v => `${Math.round(v)}′` },
      y: { fmt: metric.fmt },
      label: `${metric.label} de cada jugador por minuto`,
    }));
  }
}
// keepPlaying: the replay is being repainted in place (same tab), so playback continues after it.
function destroyCharts(keepPlaying = false) {
  st.charts.forEach(c => c.destroy()); st.charts = [];
  st.ro?.disconnect(); st.ro = null;
  if (st.replay) { st.replay.destroy(keepPlaying); st.replay = null; }
}

// again: a second try of one that did not come; the page only changes if it comes this time.
async function ensureTimeline(root, again = false) {
  if (st.timeline !== undefined || !st.data || st.data.M.m.remake) return;
  const id = st.id;
  let tl;
  try {
    tl = await loadJson(matchData(`timelines/${id}`));
  } catch { tl = null; }
  if (st.id !== id) return; // another match opened meanwhile: this timeline is not its own
  st.timeline = tl;
  if (root.dataset.route !== 'partida' || (again && !tl)) return;
  if (st.tab === 'graficas' || st.tab === 'reproductor') renderTab(root);
}

/* ---------- Reproductor (replay.js) ---------- */
function replayTab(panel, M) {
  if (M.m.remake) { panel.innerHTML = '<p class="empty">Es un remake: no hay nada que reproducir.</p>'; return; }
  if (st.timeline === undefined) { panel.innerHTML = '<p class="empty">Cargando la línea de tiempo…</p>'; return; }
  if (st.timeline === null) { panel.innerHTML = '<p class="empty">Esta partida no tiene línea de tiempo guardada, así que no se puede reproducir.</p>'; return; }
  const id = st.id;
  st.replay = mountReplay(panel, {
    M, tl: st.timeline, id, t0: st.t0,
    team: (M.ours[0] || M.parts[0])?.teamId,
    onTime: t => { if (st.id === id && st.tab === 'reproductor') replaceHash(`#/partida/${encodeURIComponent(id)}?tab=reproductor&t=${t}`); },
  });
  st.t0 = null; // the link's second is used once; later repaints keep the replay's own time
}

/* ---------- page ---------- */
// The hash keeps the tab and, on the stats tab, the column family (?tab=estadisticas&ver=linea).
function writeTabHash() {
  const q = st.tab === 'resumen' ? '' : `?tab=${st.tab}${st.tab === 'estadisticas' && st.statView !== 'general' ? `&ver=${st.statView}` : ''}`;
  replaceHash(`#/partida/${encodeURIComponent(st.id)}${q}`);
}

function setTab(root, tab) {
  st.tab = tab;
  writeTabHash();
  root.querySelectorAll('[role="tab"]').forEach(b => {
    const on = b.dataset.tab === tab;
    b.setAttribute('aria-selected', on);
    b.tabIndex = on ? 0 : -1;
  });
  renderTab(root);
}

function renderTab(root) {
  const panel = root.querySelector('#m-panel');
  if (!panel || !st.data) return;
  const M = st.data.M;
  destroyCharts(st.tab === 'reproductor');
  panel.setAttribute('aria-labelledby', `tab-${st.tab}`);
  if (st.tab === 'resumen') panel.innerHTML = summaryHtml(M);
  else if (st.tab === 'estadisticas') {
    panel.innerHTML = statsHtml(M);
    wireStats(panel);
    panel.querySelectorAll('.st-views .seg').forEach(b => b.addEventListener('click', () => {
      st.statView = b.dataset.view;
      writeTabHash();
      renderTab(root);
      panel.querySelector(`.st-views .seg[data-view="${st.statView}"]`)?.focus();
    }));
  }
  else if (st.tab === 'graficas') {
    panel.innerHTML = chartsHtml(M);
    drawCharts(root, M);
    panel.querySelectorAll('.seg').forEach(b => b.addEventListener('click', () => { st.metric = b.dataset.metric; renderTab(root); }));
    panel.querySelectorAll('.pick').forEach(b => b.addEventListener('click', () => { st.focus = Number(b.dataset.pid); renderTab(root); panel.querySelector(`.pick[data-pid="${st.focus}"]`)?.focus(); }));
    ensureTimeline(root);
  } else {
    replayTab(panel, M);
    ensureTimeline(root);
  }
}

function render(root) {
  const M = st.data.M;
  if (st.focus == null) st.focus = (M.ours[0] || M.parts[0])?.participantId ?? null;
  const tabs = TABS.map(t => `<button type="button" role="tab" id="tab-${t.id}" data-tab="${t.id}" aria-controls="m-panel" aria-selected="${t.id === st.tab}" tabindex="${t.id === st.tab ? 0 : -1}">${t.label}</button>`).join('');
  root.innerHTML = `<section class="block match" aria-labelledby="m-title">
    <div id="m-title">${headHtml(M)}</div>
    <div class="mtabs" role="tablist" aria-label="Secciones de la partida">${tabs}</div>
    <div id="m-panel" role="tabpanel" class="m-panel"></div>
  </section>`;
  const list = root.querySelector('.mtabs');
  list.addEventListener('click', e => { const b = e.target.closest('[role="tab"]'); if (b) setTab(root, b.dataset.tab); });
  list.addEventListener('keydown', e => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = TABS.findIndex(t => t.id === st.tab);
    const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length].id;
    setTab(root, next);
    root.querySelector(`#tab-${next}`)?.focus();
  });
  renderTab(root);
  st.rendered = true;
  st.title = M.ours.map(p => `${whoName(p)} (${champName(p.championName)})`).join(', ') || 'Partida';
  document.dispatchEvent(new Event('soloq:title'));
}

function message(root, text) {
  if (root.querySelector('.empty')?.dataset.msg === text) return;
  root.innerHTML = `<section class="block"><div class="block-head"><h2>Partida</h2></div><p class="empty" data-msg="${esc(text)}">${text} <a href="#/partidas">Ver el historial</a></p></section>`;
}

function requestIcons(root) {
  // only once state.json has fixed the Data Dragon version, so icons match the collector's patch
  if (st.ddAsked || !store.ddVersion) return;
  st.ddAsked = true;
  const id = st.id;
  loadSets('champion', 'item', 'summoner', 'runesReforged').then(() => { st.ddReady = true; if (st.id === id && root.dataset.route === 'partida') update(root); });
}

function update(root) {
  if (st.error) { message(root, st.error); return; }
  requestIcons(root);
  // the first paint waits for the names and icons too, for DD_WAIT_MS at most (Data Dragon slow or
  // hung): painting before and again after cut the entry choreography short and showed internal
  // champion names; the key below repaints once they arrive
  if (!st.raw || !store.view || (!st.ddReady && !st.ddWaited && store.ddVersion)) {
    if (!st.rendered) root.innerHTML = `<section class="block">${loadingHtml('Cargando partida…', 5)}</section>`;
    return;
  }
  // first paint, or a repaint once names (Data Dragon / challenge players) are available
  const key = `${store.ddVersion}|${store.view.players.length}|${st.ddReady}`;
  if (st.rendered && st.key === key) return;
  st.key = key;
  st.data = { M: buildModel(st.raw.m, st.raw.d, DEMO ? store.demoShift : 0) };
  render(root);
}

function fetchMatch(root) {
  const id = st.id;
  stateReady()
    .then(() => {
      if (!matchFilesReady()) throw noMatchDataError();
      return Promise.all([loadJson(matchData(`matches/${id}`)), loadJson(matchData(`derived/${id}`)).catch(() => null)]);
    })
    .then(([m, d]) => {
      if (st.id !== id || st.raw) return;
      Object.assign(st, { raw: { m, d }, error: null, failed: false });
      update(root);
      if (st.tab === 'graficas' || st.tab === 'reproductor') ensureTimeline(root);
    })
    .catch(e => {
      if (st.id !== id || st.raw) return;
      st.failed = true;
      st.error = e.code === NO_MATCH_DATA ? esc(e.message) : /404/.test(e.message) ? 'Esta partida no está guardada (puede que aún no se haya descargado o que no sea del reto).' : `No se pudo cargar la partida (${esc(e.message)}).`;
      if (root.dataset.route === 'partida') update(root);
    });
}
function fetchDerived(root) {
  const id = st.id;
  loadJson(matchData(`derived/${id}`)).then(d => {
    if (st.id !== id || !st.raw || st.raw.d) return;
    st.raw.d = d;
    st.key = null; // drawn again with it
    keepUi(root, () => update(root));
  }).catch(() => {});
}

export const matchPage = {
  get title() { return st.title || 'Partida'; },
  mount(root, params) {
    const id = String(params.id || '');
    const rawTab = params.query?.get('tab');
    const tab = rawTab === 'replay' ? 'reproductor' : rawTab;
    const t0 = params.query?.has('t') ? Number(params.query.get('t')) : null;
    const view = params.query?.get('ver');
    Object.assign(st, { title: null, id, tab: TABS.some(t => t.id === tab) ? tab : 'resumen', statView: statView(view).id, data: null, raw: null, error: null, rendered: false, timeline: undefined, focus: null, key: null, failed: false, ddReady: false, ddWaited: false, ddAsked: false, replay: null, t0: Number.isFinite(t0) ? t0 : null });
    if (!/^[A-Z0-9]+_\d+$/.test(id)) { st.error = `«${esc(id)}» no es un identificador de partida válido.`; update(root); return; }
    clearTimeout(st.ddTimer);
    st.ddTimer = setTimeout(() => { if (st.id !== id) return; st.ddWaited = true; if (root.dataset.route === 'partida') update(root); }, DD_WAIT_MS);
    update(root);
    fetchMatch(root);
  },
  update(root) {
    // Not stored yet, or no network when it opened: asked for again until it is there. Once it is,
    // only what did not come the first time (the calculated file, the timeline).
    if (st.failed) fetchMatch(root);
    else if (st.raw && !st.raw.d) fetchDerived(root);
    if (st.timeline === null && (st.tab === 'graficas' || st.tab === 'reproductor')) { st.timeline = undefined; ensureTimeline(root, true); }
    update(root);
  },
  unmount() { destroyCharts(); st.id = null; },
};
