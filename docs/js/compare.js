// Compare page (#/comparar): the six side by side, from stats.json only (no Riot calls).
//   1. Labels: a funny title for whoever leads (or trails) a stat, with the number behind it.
//   2. Table: per-game averages of the key stats for each player, best and worst of each row marked.
//   3. Face to face: two players, every stat one against the other, and the games they shared.
//   4. Chart: one stat game by game for the six, with dates and smoothing (each game, mean of 5 or 10, running).
//   5. Roles, every champion, games per hour of the day and streaks.
// The chart choices and the duel go in the link (#/comparar?stat=dpm&media=1&fechas=3d&a=…&b=…).
import { esc, store, DEMO, loadingHtml, fmtInt, playerLink, avatar, playerHref, historyHref, POS_ES, MIN_GAMES, NO_MATCH_DATA } from './shared.js';
import { loadStats } from './matches.js';
import { lineChart } from './charts.js';
import { champName, champImg } from './ddragon.js';
import { madridDay, TZ } from './stats.js';
import { keepUi, onField } from './keep.js';

const ROUTE = 'comparar';
const dec = (x, n = 1) => (x == null ? '—' : Number(x).toFixed(n).replace('.', ','));
const pct = x => (x == null ? '—' : `${Math.round(x * 100)}%`);
const int = x => (x == null ? '—' : fmtInt.format(Math.round(x)));
const signed = x => (x == null ? '—' : `${x > 0 ? '+' : x < 0 ? '−' : '±'}${int(Math.abs(x))}`);
const perGame = k => g => (g[k] == null || !g.games ? null : g[k] / g.games);
// Pings: only from games stored with them (stats.json → global.pingGames), and only for players with
// at least PING_MIN such games, so one noisy game does not make a label.
export const PING_MIN = 3;
const pingKind = (...kinds) => g => (g.pingGames >= PING_MIN ? kinds.reduce((s, k) => s + (g.pingKinds?.[k] || 0), 0) : null);
const pingTotal = g => (g.pingGames >= PING_MIN ? g.pings : null);
const mmss = s => { if (s == null) return '—'; const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const fmtShort = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', timeZone: 'Europe/Madrid' });

/* ---------- the table: stats.json → players[key].global (averages per game unless noted) ---------- */
// better: 1 higher is better, -1 lower is better, 0 neutral (no best/worst marks).
export const ROWS = [
  { k: 'games', l: 'Partidas', f: int, better: 0 },
  { k: 'wr', l: 'Winrate', f: pct, better: 1 },
  { k: 'kda', l: 'KDA', f: v => dec(v, 2), better: 1 },
  { k: 'kills', l: 'Kills', f: v => dec(v), better: 1 },
  { k: 'deaths', l: 'Muertes', f: v => dec(v), better: -1 },
  { k: 'assists', l: 'Asistencias', f: v => dec(v), better: 1 },
  { k: 'kp', l: 'Participación en kills', f: pct, better: 1 },
  { k: 'dpm', l: 'Daño/min', f: int, better: 1 },
  { k: 'damageShare', l: 'Cuota de daño', f: pct, better: 1 },
  { k: 'cspm', l: 'CS/min', f: v => dec(v), better: 1 },
  { k: 'gpm', l: 'Oro/min', f: int, better: 1 },
  { k: 'vpm', l: 'Visión/min', f: v => dec(v, 2), better: 1 },
  { k: 'goldDiff15', l: 'Oro ±15 contra su rival', f: signed, better: 1 },
  { k: 'soloKills', l: 'Kills en solitario', get: perGame('soloKills'), f: v => dec(v, 2), better: 1 },
  { k: 'deathsBefore10', l: 'Muertes antes del 10', f: v => dec(v, 2), better: -1 },
  { k: 'timeDead', l: 'Tiempo muerto', f: v => (v == null ? '—' : `${Math.floor(v / 60)}:${String(Math.round(v % 60)).padStart(2, '0')}`), better: -1 },
  { k: 'objectiveShare', l: 'Objetivos épicos', f: pct, better: 1 },
  { k: 'score', l: 'Nota media', f: v => dec(v), better: 1 },
  { k: 'mvp', l: 'MVPs', f: int, better: 1 },
  { k: 'pings', l: 'Pings', get: g => (g.pingGames ? g.pings : null), f: v => dec(v), better: 0 },
  { k: 'q', l: '«?» a su equipo', get: g => (g.pingGames ? g.pingKinds?.enemyMissingPings ?? 0 : null), f: v => dec(v), better: -1 },
];
// Spanish names of the ping kinds of match-v5 (a kind Riot adds later shows its raw name).
export const PING_KINDS = [
  ['enemyMissingPings', '«?» Enemigo desaparecido'], ['assistMePings', 'Ayuda'], ['retreatPings', 'Retirada'],
  ['getBackPings', 'Vuelve atrás'], ['dangerPings', 'Peligro'], ['allInPings', 'All in'], ['onMyWayPings', 'En camino'],
  ['commandPings', 'Mando'], ['pushPings', 'Empuja'], ['holdPings', 'Espera'], ['enemyVisionPings', 'Ward enemigo'],
  ['needVisionPings', 'Falta visión'], ['visionClearedPings', 'Zona limpia'], ['baitPings', 'Cebo'], ['basicPings', 'Básico'],
];
const fmtSince = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
export const pingsSinceText = (stats, shift = 0) => (stats?.pingsSince ? `desde el ${fmtSince.format(stats.pingsSince + shift)}` : '');

// Every cell of the table opens that player's games in the history, sorted by the stat when the
// history can sort by it (the rest open the list newest first).
const ROW_SORT = { pings: 'pings', q: 'interrogaciones', kda: 'kda', kills: 'kills', deaths: 'muertes', dpm: 'dano', goldDiff15: 'oro15', score: 'nota', mvp: 'nota', wr: '', games: '' };
// What each history order sorts by, for the cell's title (daño/min opens the games by total damage).
const SORT_ES = { pings: 'pings', interrogaciones: '«?» a su equipo', kda: 'KDA', kills: 'kills', muertes: 'muertes', dano: 'daño', oro15: 'oro al 15 contra su rival', nota: 'nota' };
const cellHref = (row, key, dates = '') => `#/partidas?jugador=${encodeURIComponent(key)}${ROW_SORT[row.k] ? `&orden=${ROW_SORT[row.k]}` : ''}${dates}`;
// The history's date filter for a range of the table (Spanish days).
function rangeQuery(range) {
  const r = RANGES.find(x => x[0] === range);
  if (!r || r[2] == null) return '';
  const today = madridDay(Date.now());
  const from = madridDay(Date.parse(`${today}T12:00:00Z`) - r[2] * 864e5);
  return `&desde=${from}&hasta=${range === 'ayer' ? from : today}`;
}
const valueOf = (row, g) => (g ? (row.get ? row.get(g) : g[row.k]) ?? null : null);

/* ---------- the labels ---------- */
// One label per stat: who leads it (dir 1) or trails it (dir -1), among players with MIN_GAMES.
// why(v) explains the number in plain words.
export const LABELS = [
  { id: 'rude', emoji: '🤬', name: 'El maleducado', get: pingKind('enemyMissingPings'), dir: 1, why: v => `echa ${dec(v)} «?» a su equipo por partida`, rank: v => `${dec(v)} «?» por partida` },
  { id: 'noisy', emoji: '📣', name: 'El pesado de los pings', get: pingTotal, dir: 1, why: v => `${dec(v)} pings por partida`, rank: v => `${dec(v)} pings por partida` },
  { id: 'farmer', emoji: '🌾', name: 'El granjero', k: 'cspm', dir: 1, why: v => `${dec(v)} CS por minuto` },
  { id: 'blender', emoji: '💥', name: 'La picadora', k: 'dpm', dir: 1, why: v => `${int(v)} de daño por minuto a campeones` },
  { id: 'kdaPlayer', emoji: '🧮', name: 'KDA player', k: 'kda', dir: 1, why: v => `KDA de ${dec(v, 2)}: no se muere ni queriendo`, rank: v => `KDA de ${dec(v, 2)}` },
  { id: 'kamikaze', emoji: '💀', name: 'El kamikaze', k: 'deaths', dir: 1, why: v => `${dec(v)} muertes por partida` },
  { id: 'blind', emoji: '🙈', name: 'El ciego', k: 'vpm', dir: -1, why: v => `${dec(v, 2)} de visión por minuto` },
  { id: 'duelist', emoji: '⚔️', name: 'El duelista', get: perGame('soloKills'), dir: 1, why: v => `${dec(v, 2)} kills en solitario por partida` },
  { id: 'bully', emoji: '😤', name: 'Abusón de línea', k: 'goldDiff15', dir: 1, why: v => `${signed(v)} de oro a su rival al minuto 15` },
  { id: 'donor', emoji: '🎁', name: 'El que regala la línea', k: 'goldDiff15', dir: -1, need: v => v < 0, why: v => `${signed(v)} de oro a su rival al minuto 15` },
  { id: 'killer', emoji: '🔪', name: 'El matador', k: 'kills', dir: 1, why: v => `${dec(v)} kills por partida` },
  { id: 'squire', emoji: '🛡️', name: 'El escudero', k: 'assists', dir: 1, why: v => `${dec(v)} asistencias por partida` },
  { id: 'grinder', emoji: '🕹️', name: 'El viciado', k: 'games', dir: 1, why: v => `${int(v)} partidas en el reto` },
  { id: 'ghost', emoji: '👻', name: 'El fantasma', k: 'timeDead', dir: 1, why: v => `${Math.round(v / 60)} min muerto por partida` },
  { id: 'early', emoji: '🩸', name: 'El que se muere pronto', k: 'deathsBefore10', dir: 1, why: v => `${dec(v, 2)} muertes antes del minuto 10 por partida` },
  { id: 'dragon', emoji: '🐉', name: 'El dragonero', k: 'objectiveShare', dir: 1, why: v => `está en el ${pct(v)} de los objetivos de su equipo` },
  { id: 'nanny', emoji: '🍼', name: 'La niñera', k: 'healShield', dir: 1, why: v => `${int(v)} de curas y escudos a aliados por partida` },
  { id: 'sniper', emoji: '🎯', name: 'Francotirador', k: 'skillshotsHit', dir: 1, why: v => `${dec(v)} habilidades acertadas por partida` },
  { id: 'eel', emoji: '🐍', name: 'El escurridizo', k: 'skillshotsDodged', dir: 1, why: v => `${dec(v)} habilidades esquivadas por partida` },
  { id: 'thrower', emoji: '🗑️', name: 'El tirador de partidas', get: perGame('throws'), dir: 1, why: v => `pierde el ${pct(v)} de sus partidas yendo por delante al 15` },
  { id: 'comeback', emoji: '🔄', name: 'El rey de las remontadas', get: perGame('comebacks'), dir: 1, why: v => `gana el ${pct(v)} de sus partidas yendo por detrás al 15` },
  { id: 'punchbag', emoji: '🥊', name: 'El saco de boxeo', k: 'damageTakenShare', dir: 1, why: v => `se come el ${pct(v)} del daño que recibe su equipo` },
  { id: 'everywhere', emoji: '🤝', name: 'El que está en todas', k: 'kp', dir: 1, why: v => `sale en el ${pct(v)} de las kills de su equipo` },
  { id: 'lonewolf', emoji: '🐺', name: 'El lobo solitario', k: 'kp', dir: -1, why: v => `solo sale en el ${pct(v)} de las kills de su equipo` },
  { id: 'lucky', emoji: '🍀', name: 'El que no pierde', k: 'wr', dir: 1, why: v => `gana el ${pct(v)} de sus partidas` },
  { id: 'jinx', emoji: '🐈‍⬛', name: 'El gafe', k: 'wr', dir: -1, why: v => `gana solo el ${pct(v)} de sus partidas` },
  { id: 'star', emoji: '⭐', name: 'El MVP de serie', get: perGame('mvp'), dir: 1, why: v => `MVP de la partida en el ${pct(v)} de las que juega` },
  { id: 'sadstar', emoji: '🥲', name: 'El mejor de los que pierden', get: perGame('ace'), dir: 1, why: v => `ACE (el mejor del equipo que pierde) en el ${pct(v)} de sus partidas` },
  { id: 'multi', emoji: '🎆', name: 'El de los multikills', get: g => (g.games ? ((g.doubles || 0) + (g.triples || 0) + (g.quadras || 0) + (g.pentas || 0)) / g.games : null), dir: 1, why: v => `${dec(v, 2)} multikills por partida` },
  { id: 'opener', emoji: '🥇', name: 'El madrugador', get: perGame('firstBloods'), dir: 1, why: v => `primera sangre en el ${pct(v)} de sus partidas` },
  { id: 'jailer', emoji: '⛓️', name: 'El carcelero', k: 'cc', dir: 1, why: v => `${dec(v)} s de control a rivales por partida` },
  { id: 'wrecker', emoji: '🏚️', name: 'El demoledor', k: 'towers', dir: 1, why: v => `${dec(v)} torres por partida` },
  { id: 'wardhunter', emoji: '🔦', name: 'El cazawards', k: 'wardsKilled', dir: 1, why: v => `${dec(v)} wards rivales rotos por partida` },
  { id: 'pinks', emoji: '💗', name: 'El de las pinks', k: 'controlWards', dir: 1, why: v => `${dec(v)} pinks por partida` },
  { id: 'stingy', emoji: '💸', name: 'El rata de las pinks', k: 'controlWards', dir: -1, why: v => `${dec(v)} pinks por partida` },
  { id: 'rocket', emoji: '🚀', name: 'El adelantado', k: 'xpDiff10', dir: 1, why: v => `${signed(v)} de experiencia a su rival al minuto 10` },
  { id: 'waves', emoji: '🌱', name: 'El de la oleada', k: 'csAt10', dir: 1, why: v => `${dec(v)} CS al minuto 10` },
  { id: 'spree', emoji: '🌪️', name: 'El imparable', k: 'largestSpree', dir: 1, why: v => `su mejor racha: ${int(v)} kills sin morir` },
  { id: 'monster', emoji: '🐲', name: 'El cazador de bichos', k: 'objectiveDamage', dir: 1, why: v => `${int(v)} de daño a objetivos por partida` },
  { id: 'banker', emoji: '💰', name: 'El banquero', k: 'gpm', dir: 1, why: v => `${int(v)} de oro por minuto` },
  { id: 'plates', emoji: '🪙', name: 'El de las placas', k: 'plates', dir: 1, why: v => `${dec(v)} placas de torre por partida` },
  { id: 'decorator', emoji: '🕯️', name: 'El decorador', k: 'wardsPlaced', dir: 1, why: v => `${dec(v)} wards puestos por partida` },
  { id: 'vacuum', emoji: '🧹', name: 'La aspiradora', k: 'maxCsLead', dir: 1, why: v => `llega a sacarle ${int(v)} CS a su rival de media` },
  { id: 'laneking', emoji: '🏁', name: 'El que gana la línea', k: 'laneAhead15', dir: 1, why: v => `va por delante de su rival al 15 en el ${pct(v)} de sus partidas` },
  { id: 'lanelost', emoji: '🫠', name: 'El que pierde la línea', k: 'laneAhead15', dir: -1, need: v => v < 0.5, why: v => `solo va por delante de su rival al 15 en el ${pct(v)} de sus partidas` },
  { id: 'penta', emoji: '🖐️', name: 'El pentakiller', k: 'pentas', dir: 1, why: v => `${int(v)} ${v === 1 ? 'pentakill' : 'pentakills'} en el reto` },
  { id: 'quadra', emoji: '🎇', name: 'El del cuádruple', k: 'quadras', dir: 1, why: v => `${int(v)} ${v === 1 ? 'cuádruple' : 'cuádruples'} en el reto` },
  { id: 'collector', emoji: '📉', name: 'El coleccionista de derrotas', k: 'losses', dir: 1, why: v => `${int(v)} derrotas en el reto` },
  { id: 'eternal', emoji: '⏳', name: 'El de las partidas eternas', k: 'avgDuration', dir: 1, why: v => `sus partidas duran ${mmss(v)} de media` },
  { id: 'speedrun', emoji: '⚡', name: 'El speedrunner', k: 'avgDuration', dir: -1, why: v => `sus partidas duran solo ${mmss(v)} de media` },
  { id: 'chameleon', emoji: '🦎', name: 'El camaleón', k: 'champCount', dir: 1, why: v => `${int(v)} campeones distintos en el reto` },
  { id: 'otp', emoji: '💍', name: 'El OTP', k: 'otpShare', dir: 1, why: v => `juega el ${pct(v)} de sus partidas con el mismo campeón` },
  { id: 'owl', emoji: '🦉', name: 'El trasnochador', k: 'nightShare', dir: 1, why: v => `juega el ${pct(v)} de sus partidas entre las 0 y las 7` },
  { id: 'mute', emoji: '🤐', name: 'El mudo', get: pingTotal, dir: -1, why: v => `solo ${dec(v)} pings por partida` },
  { id: 'polite', emoji: '😇', name: 'El educado', get: pingKind('enemyMissingPings'), dir: -1, why: v => `solo ${dec(v)} «?» por partida` },
  { id: 'help', emoji: '🆘', name: 'El que pide ayuda', get: pingKind('assistMePings'), dir: 1, why: v => `pide ayuda ${dec(v)} veces por partida` },
  { id: 'coward', emoji: '🐔', name: 'El cobarde', get: pingKind('retreatPings', 'getBackPings'), dir: 1, why: v => `pide retirada ${dec(v)} veces por partida` },
  { id: 'allin', emoji: '🫡', name: 'El que va a todas', get: pingKind('allInPings'), dir: 1, why: v => `pide all in ${dec(v)} veces por partida` },
  { id: 'paranoid', emoji: '⚠️', name: 'El paranoico', get: pingKind('dangerPings'), dir: 1, why: v => `avisa de peligro ${dec(v)} veces por partida` },
  { id: 'omw', emoji: '🏃', name: 'El que ya va', get: pingKind('onMyWayPings'), dir: 1, why: v => `«voy de camino» ${dec(v)} veces por partida` },
  { id: 'general', emoji: '🎖️', name: 'El general', get: pingKind('commandPings'), dir: 1, why: v => `${dec(v)} pings de mando por partida` },
  { id: 'lookout', emoji: '👁️', name: 'El vigía', get: pingKind('enemyVisionPings', 'needVisionPings', 'visionClearedPings'), dir: 1, why: v => `${dec(v)} pings de visión por partida` },
  { id: 'pusher', emoji: '⏩', name: 'El de «empuja»', get: pingKind('pushPings'), dir: 1, why: v => `pide empujar ${dec(v)} veces por partida` },
  { id: 'holder', emoji: '✋', name: 'El de «espera»', get: pingKind('holdPings'), dir: 1, why: v => `pide esperar ${dec(v)} veces por partida` },
];

// Extra per-player numbers the labels need and stats.json does not carry in `global`: average game
// length, how many champions, the share of games on the most played one and the share of night games
// (0-7 h, Spain). Pure apart from the cache; `shift` is the demo date shift.
const extrasCache = new WeakMap();
export function labelPlayers(stats, shift = DEMO ? store.demoShift : 0) {
  if (!stats) return {};
  if (extrasCache.has(stats)) return extrasCache.get(stats);
  const acc = new Map();
  for (const r of stats.rows || []) {
    if (r.remake || !(r.duration > 0)) continue;
    const h = Number(fmtHourOnly.format(r.start + shift)) % 24;
    for (const e of r.players || []) {
      let a = acc.get(e.key);
      if (!a) acc.set(e.key, (a = { n: 0, dur: 0, night: 0 }));
      a.n++; a.dur += r.duration; if (h < 7) a.night++;
    }
  }
  const out = {};
  for (const [k, s] of Object.entries(stats.players || {})) {
    const champs = Object.values(s.champions || {}).map(c => c.games || 0);
    const total = champs.reduce((x, y) => x + y, 0);
    const a = acc.get(k);
    out[k] = { ...s, global: { ...s.global,
      avgDuration: a?.n ? a.dur / a.n : null,
      champCount: champs.length || null,
      otpShare: total ? Math.max(...champs) / total : null,
      nightShare: a?.n ? a.night / a.n : null } };
  }
  extrasCache.set(stats, out);
  return out;
}

// Pure: every player with at least `min` games ranked on one label, the leader first (ties: more games).
export function labelRanking(players, lb, min = MIN_GAMES) {
  return Object.entries(players || {}).filter(([, s]) => (s.global?.games || 0) >= min)
    .map(([key, s]) => ({ key, games: s.global.games, v: lb.get ? lb.get(s.global) : s.global[lb.k] }))
    .filter(x => x.v != null && Number.isFinite(x.v))
    .sort((a, b) => (b.v - a.v) * lb.dir || b.games - a.games);
}

// Pure: labels for the given stats → [{ label, key, value }] (ties: more games, then the first in
// stats order). Only players with at least `min` games; a label needs at least two of them and a
// real gap between the first and the second. A label goes to the leader unless they already have
// MAX_PER_PLAYER, then to the next one; in a second pass, whoever still has none gets the first
// label they lead the rest of the field in after the leader (their best showing).
const MAX_PER_PLAYER = 5;
export function assignLabels(players, min = MIN_GAMES) {
  const eligible = Object.entries(players || {}).filter(([, s]) => (s.global?.games || 0) >= min);
  if (eligible.length < 2) return [];
  const out = [];
  const count = new Map();
  const ranked = [];
  for (const lb of LABELS) {
    const vals = labelRanking(players, lb, min);
    if (vals.length < 2) continue;
    if (vals[0].v === vals[1].v) continue;
    // stats that are mostly zero (throws, comebacks) only label someone who has some
    const ok = x => (lb.need ? lb.need(x.v) : true) && !(lb.dir === 1 && !(x.v > 0));
    if (!ok(vals[0])) continue;
    ranked.push({ lb, vals: vals.filter(ok) });
    const who = vals.filter(ok).find((x, i) => (count.get(x.key) || 0) < MAX_PER_PLAYER && (i === 0 || x.v !== vals[0].v)) ;
    if (!who || who !== vals[0]) continue; // only the true leader gets it in the first pass
    count.set(who.key, (count.get(who.key) || 0) + 1);
    out.push({ label: lb, key: who.key, value: who.v });
  }
  // Second pass: nobody stays without a label; give them the free label where they rank best.
  const taken = new Set(out.map(o => o.label.id));
  for (const [key] of eligible) {
    if (count.get(key)) continue;
    let best = null;
    for (const r of ranked) {
      if (taken.has(r.lb.id)) continue;
      const i = r.vals.findIndex(x => x.key === key);
      if (i >= 0 && (!best || i < best.i)) best = { i, r, x: r.vals[i] };
    }
    if (!best || best.i > 1) continue;
    taken.add(best.r.lb.id);
    count.set(key, 1);
    out.push({ label: best.r.lb, key, value: best.x.v });
  }
  return out;
}

/* ---------- the chart: stats.json → rows (one per game, every challenge player in it) ---------- */
export const SERIES = [
  { id: 'kda', l: 'KDA', get: p => (p.k + p.a) / Math.max(1, p.d), f: v => dec(v, 2) },
  { id: 'dpm', l: 'Daño/min', get: (p, r) => p.damage / (r.duration / 60), f: int },
  { id: 'cspm', l: 'CS/min', get: (p, r) => p.cs / (r.duration / 60), f: v => dec(v) },
  { id: 'gpm', l: 'Oro/min', get: (p, r) => p.gold / (r.duration / 60), f: int },
  { id: 'deaths', l: 'Muertes', get: p => p.d, f: v => dec(v) },
  { id: 'kills', l: 'Kills', get: p => p.k, f: v => dec(v) },
  { id: 'score', l: 'Nota', get: p => p.score, f: v => dec(v) },
  { id: 'pings', l: 'Pings', get: p => p.pings, f: v => dec(v) },
  { id: 'q', l: '«?»', get: p => p.q, f: v => dec(v) },
];
// How each point is smoothed: the game itself, the mean of the last N, or the mean of all so far.
export const WINDOWS = [
  { id: '1', l: 'Cada partida', n: 1, hint: 'Cada punto es una partida' },
  { id: '5', l: 'Media de 5', n: 5, hint: 'Cada punto es la media de sus últimas 5 partidas' },
  { id: '10', l: 'Media de 10', n: 10, hint: 'Cada punto es la media de sus últimas 10 partidas' },
  { id: 'todo', l: 'Acumulada', n: Infinity, hint: 'Cada punto es su media de todo el reto hasta esa partida' },
];
const WINDOW = 5;

// Pure: for each player key, [[nth game, moving average of the last `w`], ...] plus the games.
export function seriesOf(rows, keys, stat, w = WINDOW) {
  const out = new Map(keys.map(k => [k, { games: [], points: [] }]));
  const sorted = [...(rows || [])].filter(r => !r.remake && r.duration > 0).sort((a, b) => a.start - b.start);
  for (const r of sorted) {
    for (const p of r.players || []) {
      const e = out.get(p.key);
      if (!e) continue;
      const v = stat.get(p, r);
      if (v == null || !Number.isFinite(v)) continue;
      e.games.push({ v, r, p });
      const win = Number.isFinite(w) ? e.games.slice(-w) : e.games;
      e.points.push([e.games.length, Math.round((win.reduce((s, x) => s + x.v, 0) / win.length) * 100) / 100]);
    }
  }
  return out;
}

/* ---------- cara a cara: two players, every stat, and the games they shared ---------- */
const keysOf = stats => {
  const keys = (store.view?.order || []).map(p => String(p.key || '').toLowerCase()).filter(k => stats.players?.[k]);
  for (const k of Object.keys(stats.players || {})) if (!keys.includes(k)) keys.push(k);
  return keys;
};
const nameOf = (stats, k) => viewOf(k)?.name || stats.players?.[k]?.name || k;
const who = (stats, k, cls = '') => { const p = viewOf(k); return p ? playerLink(p, null, cls) : esc(nameOf(stats, k)); };

// Pure: rows of the duel and the games both played (same team or against each other).
export function duelOf(stats, a, b) {
  const ga = stats.players?.[a]?.global, gb = stats.players?.[b]?.global;
  const rows = ROWS.map(row => {
    const va = valueOf(row, ga), vb = valueOf(row, gb);
    const win = !row.better || va == null || vb == null || va === vb ? 0 : (va - vb) * row.better > 0 ? 1 : -1;
    return { row, va, vb, win };
  }).filter(r => r.va != null || r.vb != null);
  const shared = [];
  for (const r of stats.rows || []) {
    if (r.remake) continue;
    const ea = (r.players || []).find(x => x.key === a), eb = (r.players || []).find(x => x.key === b);
    if (ea && eb) shared.push({ r, ea, eb, same: ea.team === eb.team });
  }
  return { rows, shared, aWins: rows.filter(x => x.win > 0).length, bWins: rows.filter(x => x.win < 0).length };
}

function duelHtml(stats) {
  const keys = keysOf(stats);
  if (keys.length < 2) return '<p class="empty">Hacen falta dos jugadores con partidas.</p>';
  if (!keys.includes(st.a)) st.a = keys[0];
  if (!keys.includes(st.b) || st.b === st.a) st.b = keys.find(k => k !== st.a);
  const sel = (id, cur) => `<select id="${id}" class="duel-sel" aria-label="${id === 'duel-a' ? 'Primer jugador' : 'Segundo jugador'}">${keys.map(k =>
    `<option value="${esc(k)}"${k === cur ? ' selected' : ''}>${esc(nameOf(stats, k))}</option>`).join('')}</select>`;
  const d = duelOf(stats, st.a, st.b);
  const pa = viewOf(st.a), pb = viewOf(st.b);
  const ca = pa?.color || 'var(--muted)', cb = pb?.color || 'var(--muted)';
  const rows = d.rows.map(({ row, va, vb, win }) => {
    const ta = Math.abs(va ?? 0), tb = Math.abs(vb ?? 0), tot = ta + tb || 1;
    return `<div class="duel-row">
      <span class="duel-v${win > 0 ? ' won' : ''}">${va == null ? '—' : esc(row.f(va))}</span>
      <span class="duel-mid"><span class="duel-l">${esc(row.l)}</span>
        <span class="duel-bar"><i style="width:${(ta / tot) * 100}%;background:${ca}"></i><i style="width:${(tb / tot) * 100}%;background:${cb}"></i></span></span>
      <span class="duel-v r${win < 0 ? ' won' : ''}">${vb == null ? '—' : esc(row.f(vb))}</span>
    </div>`;
  }).join('');
  const vs = d.shared.filter(x => !x.same), together = d.shared.filter(x => x.same);
  const aBeat = vs.filter(x => x.ea.win).length;
  const togetherW = together.filter(x => x.ea.win).length;
  const games = d.shared.slice(0, st.sharedShown).map(x => `<li><a href="#/partida/${encodeURIComponent(x.r.id)}">
      ${champImg(x.ea.champion, 'champ sm', 28)} <b>${esc(champName(x.ea.champion))}</b> ${x.same ? 'con' : 'contra'} ${champImg(x.eb.champion, 'champ sm', 28)} <b>${esc(champName(x.eb.champion))}</b>
      <small>${esc(fmtShort.format(x.r.end + (DEMO ? store.demoShift : 0)))} · ${x.same ? (x.ea.win ? 'ganan juntos' : 'pierden juntos') : `gana ${esc(nameOf(stats, x.ea.win ? st.a : st.b))}`}</small></a></li>`).join('');
  const lead = d.aWins === d.bWins ? 'Empate técnico' : `Gana ${esc(nameOf(stats, d.aWins > d.bWins ? st.a : st.b))}`;
  return `<div class="duel" style="--ca:${ca};--cb:${cb}">
      <div class="duel-head">
        <div class="duel-side" style="--c:${ca}">${pa ? avatar(pa, 'lg') : ''}${sel('duel-a', st.a)}</div>
        <div class="duel-score"><b>${d.aWins}</b><span>–</span><b>${d.bWins}</b><small>${lead} en estadísticas</small></div>
        <div class="duel-side r" style="--c:${cb}">${sel('duel-b', st.b)}${pb ? avatar(pb, 'lg') : ''}</div>
      </div>
      <div class="duel-rows">${rows}</div>
      <div class="duel-shared">
        <h3 class="cmp-sub">Cuando coinciden</h3>
        ${d.shared.length ? `<p>${vs.length ? `En contra: <b>${aBeat}–${vs.length - aBeat}</b> para ${who(stats, aBeat >= vs.length - aBeat ? st.a : st.b)}` : 'Nunca se han enfrentado'}${together.length ? ` · Juntos: <b>${togetherW}V ${together.length - togetherW}D</b>` : ''}</p>
          <ul class="duel-games">${games}</ul>${d.shared.length > st.sharedShown ? `<p class="more"><button type="button" class="btn-link" data-shared="more">Ver ${Math.min(SHARED_STEP, d.shared.length - st.sharedShown)} más</button> <button type="button" class="btn-link ghost" data-shared="all">Ver las ${d.shared.length}</button></p>` : ''}`
        : '<p class="hint">Aún no han coincidido en ninguna partida.</p>'}
      </div>
    </div>`;
}

/* ---------- roles and champions: every one, not a top N ---------- */
const ROLES = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
function rolesTableHtml(stats) {
  const keys = keysOf(stats);
  const cell = (k, role) => {
    const r = stats.players[k]?.roles?.[role];
    if (!r?.games) return '<td class="r muted">—</td>';
    const href = `${historyHref({ jugador: k, rol: role })}`;
    return `<td class="r"><a class="cmp-cell role-cell" href="${esc(href)}" style="--w:${Math.round((r.wr || 0) * 100)}%">
      <b>${r.games}</b> <small>${pct(r.wr)} · ${dec(r.kda, 1)} KDA${r.score != null ? ` · ${dec(r.score)}` : ''}</small></a></td>`;
  };
  return `<div class="table-scroll"><table class="board cmp-table cmp-roles"><thead><tr><th scope="col">Jugador</th>${ROLES.map(r => `<th class="r" scope="col">${esc(POS_ES[r])}</th>`).join('')}</tr></thead>
    <tbody>${keys.map(k => `<tr><th scope="row">${who(stats, k)}</th>${ROLES.map(r => cell(k, r)).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="hint">Partidas en cada rol, winrate, KDA y nota media. Toca una casilla para ver esas partidas.</p>`;
}

function champsHtml(stats) {
  const keys = keysOf(stats);
  return `<div class="cmp-champs">${keys.map(k => {
    const list = Object.entries(stats.players[k]?.champions || {}).map(([c, g]) => ({ c, ...g })).sort((a, b) => b.games - a.games || b.wr - a.wr);
    const p = viewOf(k);
    return `<article class="cmp-card" style="--c:${p?.color || 'var(--muted)'}"><h3>${who(stats, k)} <small class="muted">${list.length} campeones</small></h3>
      <ul class="champ-list">${list.map(x => `<li><a href="${esc(historyHref({ jugador: k, campeon: x.c }))}">${champImg(x.c, 'champ sm', 28)}<span>${esc(champName(x.c))}</span>
        <small>${x.games} · ${pct(x.wr)} · ${dec(x.kda, 1)}</small></a></li>`).join('')}</ul></article>`;
  }).join('')}</div><p class="hint">Todos los campeones de cada uno: partidas, winrate y KDA. Toca uno para ver sus partidas con él.</p>`;
}

/* ---------- when they play: games per hour (Spain) ---------- */
const fmtHourOnly = new Intl.DateTimeFormat('es-ES', { hour: 'numeric', hourCycle: 'h23', timeZone: TZ });
export function hoursOf(rows, keys, shift = 0) {
  const out = new Map(keys.map(k => [k, Array.from({ length: 24 }, () => ({ n: 0, w: 0 }))]));
  for (const r of rows || []) {
    if (r.remake) continue;
    const h = Number(fmtHourOnly.format(r.start + shift)) % 24;
    for (const e of r.players || []) {
      const row = out.get(e.key);
      if (!row) continue;
      row[h].n++;
      if (e.win) row[h].w++;
    }
  }
  return out;
}
function hoursHtml(stats) {
  const keys = keysOf(stats);
  const data = hoursOf(stats.rows, keys, DEMO ? store.demoShift : 0);
  const max = Math.max(1, ...[...data.values()].flatMap(r => r.map(x => x.n)));
  const night = h => h < 7;
  const note = keys.map(k => {
    const r = data.get(k);
    const n = r.reduce((s, x) => s + x.n, 0);
    if (!n) return null;
    const owl = r.reduce((s, x, h) => s + (night(h) ? x.n : 0), 0) / n;
    return { k, owl };
  }).filter(Boolean).sort((a, b) => b.owl - a.owl)[0];
  return `<div class="table-scroll"><table class="heat"><thead><tr><th scope="col"><span class="sr-only">Jugador</span></th>${Array.from({ length: 24 }, (_, h) => `<th scope="col">${h % 3 === 0 ? h : ''}</th>`).join('')}</tr></thead>
    <tbody>${keys.map(k => {
      const p = viewOf(k);
      return `<tr><th scope="row">${who(stats, k)}</th>${data.get(k).map((x, h) => `<td title="${esc(`${nameOf(stats, k)}, ${h}:00-${h + 1}:00: ${x.n} ${x.n === 1 ? 'partida' : 'partidas'}${x.n ? `, ${x.w}V ${x.n - x.w}D` : ''}`)}"
        style="--a:${x.n ? 0.15 + 0.85 * (x.n / max) : 0};--c:${p?.color || 'var(--accent)'}">${x.n || ''}</td>`).join('')}</tr>`;
    }).join('')}</tbody></table></div>
    <p class="hint">Partidas empezadas en cada hora (hora de España); más color, más partidas.${note && note.owl > 0 ? ` 🦉 El más trasnochador: <b>${esc(nameOf(stats, note.k))}</b>, el ${pct(note.owl)} de sus partidas entre las 0 y las 7.` : ''}</p>`;
}

/* ---------- streaks (state.json: every game of the challenge) ---------- */
function streaksHtml() {
  const v = store.view;
  if (!v) return '';
  const rows = v.order.filter(p => p.games.length).map(p => {
    const c = p.streak.current;
    return `<tr><th scope="row">${playerLink(p)}</th>
      <td class="r"><span class="chip win">${p.streak.bestW}V</span></td>
      <td class="r"><span class="chip loss">${p.streak.bestL}D</span></td>
      <td class="r">${c ? `<span class="chip ${c.win ? 'win' : 'loss'}">${c.n}${c.win ? 'V' : 'D'}</span>` : '—'}</td>
      <td class="r">${p.games.length}</td></tr>`;
  }).join('');
  return `<div class="table-scroll"><table class="board cmp-table"><thead><tr><th scope="col">Jugador</th><th class="r" scope="col">Mejor racha</th><th class="r" scope="col">Peor racha</th><th class="r" scope="col">Ahora</th><th class="r" scope="col">Partidas</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/* ---------- page ---------- */
const SHARED_STEP = 12;
const st = { panel: 'etiquetas', trange: 'todo', sharedShown: SHARED_STEP, picked: null, stats: null, error: null, chart: null, drawn: null, stat: 'dpm', win: '5', range: 'todo', a: null, b: null };
// Date range of the chart (Spanish days): [id, label, days back from today or null for all].
const RANGES = [['todo', 'Todo el reto', null], ['hoy', 'Hoy', 0], ['ayer', 'Ayer', 1], ['3d', '3 días', 2], ['7d', '7 días', 6]];
function inRange(row, shift, range = st.range) {
  const r = RANGES.find(x => x[0] === range);
  if (!r || r[2] == null) return true;
  const today = madridDay(Date.now());
  const day = madridDay(row.end + shift);
  const from = madridDay(Date.parse(`${today}T12:00:00Z`) - r[2] * 864e5);
  return range === 'ayer' ? day === from : day >= from && day <= today;
}
const winOf = () => WINDOWS.find(w => w.id === st.win) || WINDOWS[1];
const mounted = root => root.dataset.route === ROUTE;

function viewOf(key) {
  return store.view?.players.find(p => String(p.key || '').toLowerCase() === key) || null;
}

// The whole field on one label: everyone with MIN_GAMES ranked, the holder marked, and whoever has
// fewer games listed apart (they do not count yet).
function rankHtml(stats, players, lb, holder) {
  const ranked = labelRanking(players, lb);
  const out = Object.entries(players || {}).filter(([, s]) => (s.global?.games || 0) > 0 && s.global.games < MIN_GAMES);
  return `<ol class="lb-rank">${ranked.map((x, i) => `<li class="${x.key === holder ? 'holder' : ''}"><span class="lb-pos">${i + 1}</span>${who(stats, x.key)}<small>${esc((x.key === holder || !lb.rank ? lb.why : lb.rank)(x.v))}</small></li>`).join('')}</ol>
    ${out.length ? `<p class="hint lb-out">No cuentan aún (menos de ${MIN_GAMES} partidas): ${out.map(([k, s]) => `${who(stats, k)} (${s.global.games})`).join(', ')}</p>` : ''}`;
}

function labelsHtml(stats) {
  const players = labelPlayers(stats);
  const got = assignLabels(players);
  if (!got.length) return `<p class="empty">Las etiquetas salen cuando al menos dos tengan ${MIN_GAMES} partidas guardadas.</p>`;
  const byKey = new Map();
  for (const g of got) { if (!byKey.has(g.key)) byKey.set(g.key, []); byKey.get(g.key).push(g); }
  const order = keysOf(stats).filter(k => byKey.has(k));
  const holderOf = new Map(got.map(g => [g.label.id, g.key]));
  const all = LABELS.filter(lb => labelRanking(players, lb).length);
  return `<div class="cmp-labels">${order.map(k => {
    const p = viewOf(k);
    const name = p ? playerLink(p) : esc(stats.players[k]?.name || k);
    return `<article class="cmp-card" style="--c:${p?.color || 'var(--muted)'}">
        <h3>${name}</h3>
        <ul>${byKey.get(k).map(g => `<li><details class="lb"><summary><span class="cmp-emoji" aria-hidden="true">${g.label.emoji}</span>
          <span><b>${esc(g.label.name)}</b><small>${esc(g.label.why(g.value))}</small></span></summary>
          ${rankHtml(stats, players, g.label, k)}</details></li>`).join('')}</ul>
      </article>`;
  }).join('')}</div>
    <p class="hint">Toca una etiqueta para ver cómo van los seis en ella. Cada uno lleva como mucho 5.</p>
    <details class="lb-all"><summary>Ver las ${all.length} etiquetas y la clasificación de cada una</summary>
      <div class="cmp-labels lb-grid">${all.map(lb => {
        const h = holderOf.get(lb.id);
        return `<article class="cmp-card lb-card" id="lb-${lb.id}" style="--c:${h ? viewOf(h)?.color || 'var(--muted)' : 'var(--line)'}">
          <h3><span aria-hidden="true">${lb.emoji}</span> ${esc(lb.name)}${h ? '' : ' <small class="muted">sin dueño</small>'}</h3>
          ${rankHtml(stats, players, lb, h)}</article>`;
      }).join('')}</div>
      <p class="hint">«Sin dueño»: el primero ya tiene 5 etiquetas, hay empate arriba o nadie llega al mínimo.</p>
    </details>`;
}

/* ---------- duos and rivalries: every pair of the six, together and against ---------- */
// Pure: one entry per pair (keys in alphabetical order) with games together and against.
export function pairsOf(rows, keys) {
  const m = new Map();
  for (const r of rows || []) {
    if (r.remake) continue;
    const ps = (r.players || []).filter(p => keys.includes(p.key)).sort((x, y) => (x.key < y.key ? -1 : 1));
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const x = ps[i], y = ps[j], id = `${x.key}|${y.key}`;
      let e = m.get(id);
      if (!e) m.set(id, (e = { a: x.key, b: y.key, with: 0, withW: 0, vs: 0, aBeat: 0, ids: [] }));
      e.ids.push(r.id);
      if (x.team === y.team) { e.with++; if (x.win) e.withW++; } else { e.vs++; if (x.win) e.aBeat++; }
    }
  }
  return m;
}
const pairOf = (pairs, a, b) => {
  const e = pairs.get(a < b ? `${a}|${b}` : `${b}|${a}`);
  if (!e) return null;
  return e.a === a ? e : { ...e, a: e.b, b: e.a, aBeat: e.vs - e.aBeat };
};

// Pure: the funny pair titles, each with the pair and the reason.
export function pairLabels(pairs) {
  const list = [...pairs.values()];
  const out = [];
  const best = (xs, score) => xs.map(x => ({ x, s: score(x) })).filter(y => y.s != null).sort((p, q) => q.s - p.s)[0]?.x;
  const two = list.filter(e => e.with >= 2);
  const gold = best(two.filter(e => e.withW / e.with > 0.5), e => e.withW / e.with + e.with / 1000);
  if (gold) out.push({ emoji: '💞', name: 'La pareja de oro', a: gold.a, b: gold.b, why: `juntos ganan ${gold.withW} de ${gold.with}` });
  const cursed = best(two.filter(e => e.withW / e.with < 0.5), e => 1 - e.withW / e.with + e.with / 1000);
  if (cursed) out.push({ emoji: '💔', name: 'La pareja maldita', a: cursed.a, b: cursed.b, why: `juntos pierden ${cursed.with - cursed.withW} de ${cursed.with}` });
  const glued = best(list.filter(e => e.with), e => e.with);
  if (glued && glued !== gold && glued !== cursed) out.push({ emoji: '🫂', name: 'Los inseparables', a: glued.a, b: glued.b, why: `${glued.with} partidas en el mismo equipo` });
  const rivals = best(list.filter(e => e.vs), e => e.vs);
  if (rivals) out.push({ emoji: '😈', name: 'Enemigos íntimos', a: rivals.a, b: rivals.b, why: `${rivals.vs} ${rivals.vs === 1 ? 'partida' : 'partidas'} uno contra otro` });
  const exec = best(list.filter(e => e.vs >= 2 && e.aBeat !== e.vs - e.aBeat), e => Math.abs(2 * e.aBeat - e.vs) + e.vs / 1000);
  if (exec) {
    const aWon = exec.aBeat > exec.vs - exec.aBeat;
    const w = aWon ? exec.a : exec.b, l = aWon ? exec.b : exec.a, n = Math.max(exec.aBeat, exec.vs - exec.aBeat);
    out.push({ emoji: '👊', name: 'El verdugo', a: w, b: l, why: `le gana ${n}-${exec.vs - n} cuando se cruzan`, verb: 'de' });
  }
  return out;
}

function pairsHtml(stats) {
  const keys = keysOf(stats);
  const pairs = pairsOf(stats.rows, keys);
  if (!pairs.size) return '<p class="empty">Aún no han coincidido dos del reto en la misma partida.</p>';
  const titles = pairLabels(pairs);
  const cell = (r, c) => {
    if (r === c) return '<td class="pair-self" aria-hidden="true"></td>';
    const e = pairOf(pairs, r, c);
    if (!e) return '<td class="muted">—</td>';
    const tog = e.with ? `<span title="Juntos">🤝 ${e.withW}-${e.with - e.withW}</span>` : '';
    const vs = e.vs ? `<span title="En contra: victorias de ${esc(nameOf(stats, r))} y de ${esc(nameOf(stats, c))}">⚔️ ${e.aBeat}-${e.vs - e.aBeat}</span>` : '';
    return `<td><button type="button" class="pair-cell" data-duel="${esc(r)}|${esc(c)}" aria-label="${esc(`${nameOf(stats, r)} y ${nameOf(stats, c)}: abrir el cara a cara`)}">${tog}${vs}</button></td>`;
  };
  return `${titles.length ? `<ul class="pair-titles">${titles.map(t => `<li><span class="cmp-emoji" aria-hidden="true">${t.emoji}</span>
      <span><b>${esc(t.name)}</b> ${who(stats, t.a)} ${t.verb ? esc(t.verb) : 'y'} ${who(stats, t.b)}<small>${esc(t.why)}</small></span>
      <button type="button" class="linkish" data-duel="${esc(t.a)}|${esc(t.b)}">Cara a cara</button></li>`).join('')}</ul>` : ''}
    <div class="table-scroll"><table class="board cmp-table pair-table"><thead><tr><th scope="col"><span class="sr-only">Jugador</span></th>${keys.map(k => `<th scope="col" class="r">${who(stats, k)}</th>`).join('')}</tr></thead>
      <tbody>${keys.map(r => `<tr><th scope="row">${who(stats, r)}</th>${keys.map(c => cell(r, c)).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="hint">Cada casilla, desde el jugador de la fila: 🤝 victorias y derrotas en el mismo equipo, ⚔️ cuántas le gana y cuántas le pierde al de la columna cuando van en contra. Tócala para abrir su cara a cara.</p>`;
}

/* ---------- pings: per game, by kind ---------- */
function pingsHtml(stats) {
  const keys = keysOf(stats).filter(k => stats.players[k]?.global?.pingGames);
  if (!keys.length) return '<p class="empty">Aún no hay partidas guardadas con pings: salen en las que se descarguen a partir de ahora (y las viejas se vuelven a bajar poco a poco).</p>';
  const known = new Set(keys.flatMap(k => Object.keys(stats.players[k].global.pingKinds || {})));
  const all = [...PING_KINDS.filter(([k]) => known.has(k)), ...[...known].filter(k => !PING_KINDS.some(([x]) => x === k)).map(k => [k, k])];
  const g = k => stats.players[k].global;
  // Kinds nobody used get one line instead of a row of zeros.
  const used = ([kind]) => keys.some(k => (g(k).pingKinds?.[kind] || 0) > 0);
  const kinds = all.filter(used), unused = all.filter(x => !used(x)).map(([, l]) => l);
  const row = (label, get, better = 0, sort = '') => {
    const vals = keys.map(k => get(g(k)));
    const ok = vals.filter((v, i) => v != null && g(keys[i]).pingGames >= PING_MIN);
    const hi = ok.length > 1 ? Math.max(...ok) : null, lo = ok.length > 1 ? Math.min(...ok) : null;
    return `<tr><th scope="row">${esc(label)}</th>${vals.map((v, i) => {
      const cls = hi === lo || v == null || g(keys[i]).pingGames < PING_MIN ? '' : v === hi ? (better < 0 ? ' worst' : ' hot') : '';
      const href = sort ? `#/partidas?jugador=${encodeURIComponent(keys[i])}&orden=${sort}` : '';
      return `<td class="r num${cls}">${v == null ? '—' : href ? `<a class="cmp-cell" href="${esc(href)}">${esc(dec(v))}</a>` : esc(dec(v))}</td>`;
    }).join('')}</tr>`;
  };
  const since = pingsSinceText(stats, DEMO ? store.demoShift : 0);
  return `<div class="table-scroll"><table class="board cmp-table ping-table">
      <thead><tr><th scope="col"><span class="sr-only">Ping</span></th>${keys.map(k => `<th class="r" scope="col" style="--c:${viewOf(k)?.color || 'var(--muted)'}"><span class="cmp-th">${who(stats, k)}</span></th>`).join('')}</tr></thead>
      <tbody>
        <tr><th scope="row">Partidas con pings</th>${keys.map(k => `<td class="r num">${g(k).pingGames}</td>`).join('')}</tr>
        ${row('Pings por partida', x => x.pings, 0, 'pings')}
        ${kinds.map(([k, l]) => row(l, x => x.pingKinds?.[k] ?? 0, k === 'enemyMissingPings' ? -1 : 0, k === 'enemyMissingPings' ? 'interrogaciones' : '')).join('')}
      </tbody></table></div>
    ${unused.length ? `<p class="hint">Nadie ha usado todavía: ${esc(unused.join(', '))}.</p>` : ''}
    <p class="hint">Media por partida de cada tipo de ping${since ? `, con las partidas guardadas ${esc(since)}` : ''}. Resaltado, el que más hace de cada uno (en rojo los «?»). Las etiquetas de pings piden ${PING_MIN} partidas con pings. Riot no da el chat, solo los pings.</p>`;
}

/* ---------- records: each player's best (or worst) single game in each stat ---------- */
export const RECORDS = [
  { id: 'kills', l: 'Más kills', get: p => p.k, f: int },
  { id: 'deaths', l: 'Más muertes', get: p => p.d, f: int, shame: true },
  { id: 'assists', l: 'Más asistencias', get: p => p.a, f: int },
  { id: 'kda', l: 'Mejor KDA', get: p => (p.k + p.a) / Math.max(1, p.d), f: v => dec(v, 2) },
  { id: 'damage', l: 'Más daño', get: p => p.damage, f: int },
  { id: 'dpm', l: 'Más daño/min', get: (p, r) => p.damage / (r.duration / 60), f: int },
  { id: 'cspm', l: 'Más CS/min', get: (p, r) => p.cs / (r.duration / 60), f: v => dec(v) },
  { id: 'gold', l: 'Más oro', get: p => p.gold, f: int },
  { id: 'gd15', l: 'Más oro a su rival al 15', get: p => p.gd15, f: signed },
  { id: 'vision', l: 'Más visión', get: p => p.vision, f: int },
  { id: 'kp', l: 'Más participación en kills', get: p => p.kp, f: pct },
  { id: 'score', l: 'Mejor nota', get: p => p.score, f: v => dec(v) },
  { id: 'worst', l: 'Peor nota', get: p => p.score, f: v => dec(v), dir: -1, shame: true },
  { id: 'pings', l: 'Más pings', get: p => p.pings, f: int, shame: true },
  { id: 'q', l: 'Más «?» a su equipo', get: p => p.q, f: int, shame: true },
  { id: 'long', l: 'Partida más larga', get: (p, r) => r.duration, f: mmss },
  { id: 'short', l: 'Partida más corta', get: (p, r) => r.duration, f: mmss, dir: -1 },
];
// Pure: record id → player key → { v, r, p } (their best game for it; ties keep the oldest).
export function recordsOf(rows, keys) {
  const out = new Map(RECORDS.map(rc => [rc.id, new Map()]));
  const sorted = [...(rows || [])].filter(r => !r.remake && r.duration > 0).sort((a, b) => a.start - b.start);
  for (const r of sorted) for (const p of r.players || []) {
    if (!keys.includes(p.key)) continue;
    for (const rc of RECORDS) {
      const v = rc.get(p, r);
      if (v == null || !Number.isFinite(v)) continue;
      const m = out.get(rc.id), cur = m.get(p.key);
      if (!cur || (v - cur.v) * (rc.dir || 1) > 0) m.set(p.key, { v, r, p });
    }
  }
  return out;
}

function recordsHtml(stats) {
  const keys = keysOf(stats);
  const recs = recordsOf(stats.rows, keys);
  const shift = DEMO ? store.demoShift : 0;
  const head = keys.map(k => `<th class="r" scope="col" style="--c:${viewOf(k)?.color || 'var(--muted)'}"><span class="cmp-th">${who(stats, k)}</span></th>`).join('');
  const body = RECORDS.map(rc => {
    const m = recs.get(rc.id);
    if (!m.size) return '';
    const top = [...m.values()].reduce((b, x) => (!b || (x.v - b.v) * (rc.dir || 1) > 0 ? x : b), null);
    return `<tr><th scope="row">${esc(rc.l)}</th>${keys.map(k => {
      const x = m.get(k);
      if (!x) return '<td class="r muted">—</td>';
      return `<td class="r${x.v === top.v ? (rc.shame ? ' worst' : ' best') : ''}"><a class="rec-cell" href="#/partida/${encodeURIComponent(x.r.id)}" title="${esc(`${champName(x.p.champion)}, ${fmtShort.format(x.r.end + shift)}`)}">
        ${champImg(x.p.champion, 'champ xs', 20)}<b>${esc(rc.f(x.v))}</b></a></td>`;
    }).join('')}</tr>`;
  }).join('');
  return `<div class="table-scroll"><table class="board cmp-table rec-table"><thead><tr><th scope="col"><span class="sr-only">Récord</span></th>${head}</tr></thead><tbody>${body}</tbody></table></div>
    <p class="hint">La mejor partida de cada uno en cada estadística (con el campeón); en amarillo, el récord del reto (en rojo si es para avergonzarse). Toca una para abrirla.</p>`;
}

// Pure: per-game averages from stats.json rows (what a date range can use), in the shape of
// players[key].global for the fields the rows carry; the rest stay undefined (shown as —).
export function rowGlobals(rows, keys) {
  const acc = new Map(keys.map(k => [k, []]));
  for (const r of rows || []) {
    if (r.remake || !(r.duration > 0)) continue;
    for (const e of r.players || []) acc.get(e.key)?.push({ e, min: r.duration / 60 });
  }
  const out = {};
  for (const [k, gs] of acc) {
    const n = gs.length;
    if (!n) { out[k] = { games: 0 }; continue; }
    const sum = f => gs.reduce((s, x) => s + (f(x) || 0), 0);
    const avgOf = f => { const v = gs.map(f).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const mins = sum(x => x.min);
    const K = sum(x => x.e.k), D = sum(x => x.e.d), A = sum(x => x.e.a);
    const withPings = gs.filter(x => x.e.pings != null);
    out[k] = {
      games: n, wins: gs.filter(x => x.e.win).length, wr: gs.filter(x => x.e.win).length / n,
      kda: (K + A) / Math.max(1, D), kills: K / n, deaths: D / n, assists: A / n,
      kp: avgOf(x => x.e.kp), damageShare: avgOf(x => x.e.share),
      dpm: sum(x => x.e.damage) / mins, cspm: sum(x => x.e.cs) / mins, gpm: sum(x => x.e.gold) / mins, vpm: sum(x => x.e.vision) / mins,
      goldDiff15: avgOf(x => x.e.gd15), soloKills: sum(x => x.e.solo), score: avgOf(x => x.e.score),
      mvp: gs.filter(x => x.e.tag === 'MVP').length,
      pingGames: withPings.length,
      pings: withPings.length ? withPings.reduce((s, x) => s + x.e.pings, 0) / withPings.length : null,
      pingKinds: withPings.length ? { enemyMissingPings: withPings.reduce((s, x) => s + (x.e.q || 0), 0) / withPings.length } : null,
    };
  }
  return out;
}

function tableHtml(stats) {
  const keys = (store.view?.order || []).map(p => String(p.key || '').toLowerCase()).filter(k => stats.players?.[k]);
  for (const k of Object.keys(stats.players || {})) if (!keys.includes(k)) keys.push(k);
  if (!keys.length) return '<p class="empty">Aún no hay partidas guardadas.</p>';
  const shift = DEMO ? store.demoShift : 0;
  const ranged = st.trange !== 'todo';
  const G = ranged ? rowGlobals((stats.rows || []).filter(r => inRange(r, shift, st.trange)), keys) : null;
  const glob = k => (ranged ? G[k] : stats.players[k].global);
  const picker = `<div class="segs cmp-tranges" role="group" aria-label="Fechas de la tabla">${RANGES.map(([id, l]) =>
    `<button type="button" class="seg${id === st.trange ? ' on' : ''}" data-trange="${id}" aria-pressed="${id === st.trange}">${esc(l)}</button>`).join('')}</div>`;
  const head = keys.map(k => {
    const p = viewOf(k);
    return `<th class="r" scope="col" style="--c:${p?.color || 'var(--muted)'}"><span class="cmp-th">${p ? playerLink(p) : esc(stats.players[k].name)}</span></th>`;
  }).join('');
  const body = ROWS.map(row => {
    const vals = keys.map(k => valueOf(row, glob(k)));
    const known = vals.filter(v => v != null);
    const enough = keys.map(k => (glob(k)?.games || 0) >= (ranged ? 1 : MIN_GAMES));
    const ranked = vals.map((v, i) => (v != null && enough[i] ? v : null)).filter(v => v != null);
    const best = row.better && ranked.length > 1 ? (row.better > 0 ? Math.max(...ranked) : Math.min(...ranked)) : null;
    const worst = row.better && ranked.length > 1 ? (row.better > 0 ? Math.min(...ranked) : Math.max(...ranked)) : null;
    const cells = vals.map((v, i) => {
      const cls = best === worst || !enough[i] || v == null ? '' : v === best ? ' best' : v === worst ? ' worst' : '';
      return `<td class="r num${cls}">${v == null ? '—' : `<a class="cmp-cell" href="${esc(cellHref(row, keys[i], rangeQuery(st.trange)))}" title="Ver sus partidas${ROW_SORT[row.k] ? ` ordenadas por ${esc(SORT_ES[ROW_SORT[row.k]])}` : ''}">${esc(row.f(v))}</a>`}</td>`;
    }).join('');
    const chartable = SERIES.some(s => s.id === row.k);
    const label = chartable ? `<button type="button" class="linkish" data-stat="${row.k}">${esc(row.l)}</button>` : esc(row.l);
    return known.length ? `<tr><th scope="row">${label}</th>${cells}</tr>` : '';
  }).join('');
  const label = RANGES.find(x => x[0] === st.trange)?.[1] || '';
  const games = ranged ? keys.reduce((s, k) => s + (G[k]?.games || 0), 0) : null;
  return `${picker}${ranged && !games ? '<p class="empty">Nadie jugó en esas fechas.</p>' : `<div class="table-scroll"><table class="board cmp-table">
      <thead><tr><th scope="col"><span class="sr-only">Estadística</span></th>${head}</tr></thead>
      <tbody>${body}</tbody></table></div>`}
    <p class="hint">${ranged ? `Media por partida de ${label === 'Hoy' || label === 'Ayer' ? label.toLowerCase() : `los últimos ${label}`}, con lo que guarda cada fila del historial (las estadísticas que no tiene no salen). En amarillo el mejor y en rojo el peor de cada fila.` : `Media por partida de todo el reto. En amarillo el mejor y en rojo el peor de cada fila (solo cuentan quienes tienen ${MIN_GAMES} partidas o más).`} Toca el nombre de una estadística subrayada para verla en «Partida a partida», o una cifra para abrir las partidas de ese jugador (ordenadas por esa estadística cuando el historial puede).</p>`;
}

function chartShell() {
  return `<div class="segs cmp-picks" role="group" aria-label="Estadística de la gráfica">${SERIES.map(s =>
    `<button type="button" class="seg${s.id === st.stat ? ' on' : ''}" data-stat="${s.id}" aria-pressed="${s.id === st.stat}">${esc(s.l)}</button>`).join('')}</div>
    <div class="segs cmp-ranges" role="group" aria-label="Fechas">${RANGES.map(([id, l]) =>
    `<button type="button" class="seg${id === st.range ? ' on' : ''}" data-range="${id}" aria-pressed="${id === st.range}">${esc(l)}</button>`).join('')}</div>
    <div class="segs cmp-wins" role="group" aria-label="Cómo se suaviza">${WINDOWS.map(w =>
    `<button type="button" class="seg${w.id === st.win ? ' on' : ''}" data-win="${w.id}" aria-pressed="${w.id === st.win}">${esc(w.l)}</button>`).join('')}</div>
    <div class="ch-legend legend" id="cmp-legend"></div>
    <div id="cmp-chart" class="chart"></div>
    <p class="hint note" id="cmp-note">${esc(winOf().hint)}, con todas sus partidas del reto; en el eje, su partida número N.</p>
    <div id="cmp-pick" class="cmp-pick" aria-live="polite"></div>`;
}

function renderChart(root) {
  const box = root.querySelector('#cmp-chart');
  if (!box || !st.stats) return;
  if (st.chart) { st.chart.destroy(); st.chart = null; }
  // drawn when its tab is shown (a hidden box has no width to draw to)
  if (box.closest('[role="tabpanel"]')?.hidden) return;
  const stat = SERIES.find(s => s.id === st.stat) || SERIES[0];
  const keys = keysOf(st.stats); // the standings order, like every table of the page
  const shift0 = DEMO ? store.demoShift : 0;
  const data = seriesOf((st.stats.rows || []).filter(r => inRange(r, shift0)), keys, stat, winOf().n);
  const note = root.querySelector('#cmp-note');
  const rl = RANGES.find(x => x[0] === st.range);
  const scope = rl && rl[2] != null ? `con sus partidas de ${rl[1].toLowerCase() === 'hoy' || rl[1] === 'Ayer' ? rl[1].toLowerCase() : `los últimos ${rl[1]}`}` : 'con todas sus partidas del reto';
  if (note) note.textContent = `${winOf().hint}, ${scope}; en el eje, su partida número N. Toca la gráfica para ver y abrir esas partidas.`;
  if (![...data.values()].some(d => d.points.length)) { box.innerHTML = '<p class="empty">Nadie jugó en esas fechas.</p>'; root.querySelector('#cmp-legend').innerHTML = ''; return; }
  const shift = DEMO ? store.demoShift : 0;
  const series = keys.filter(k => data.get(k).points.length).map(k => {
    const p = viewOf(k);
    return { id: k, name: p?.name || st.stats.players[k].name, color: p?.color || 'var(--muted)', points: data.get(k).points };
  });
  root.querySelector('#cmp-legend').innerHTML = series.map(s => `<span class="legend-item" style="--c:${s.color}"><i></i>${esc(s.name)}</span>`).join('');
  const most = Math.max(0, ...series.map(s => s.points.length));
  st.chart = lineChart(box, {
    series,
    x: { fmt: v => `${v}.ª`, step: most > 40 ? 10 : most > 12 ? 5 : 1 },
    y: { fmt: v => stat.f(v), zero: stat.id !== 'score' },
    height: { wide: 320, narrow: 260 },
    label: `${stat.l} de los seis partida a partida (${winOf().l.toLowerCase()})`,
    onPick: x => { st.picked = Math.round(x); pickHtml(root, data, series, stat); },
    tip: (x, rows) => `<div class="tip-date">${x}.ª partida de cada uno</div>` + rows.map(rw => {
      const g = data.get(rw.s.id)?.games[x - 1];
      const extra = g ? ` · ${esc(champName(g.p.champion))} ${esc(fmtShort.format(g.r.end + shift))}` : '';
      return `<div class="tip-row"><span class="dot" style="--c:${rw.s.color}"></span><span>${esc(rw.s.name)}${extra}</span><span>${esc(stat.f(rw.y))}</span></div>`;
    }).join(''),
  });
}

// The games under a tap on the chart: the Nth game of each player, each one a link to the match.
function pickHtml(root, data, series, stat) {
  const box = root.querySelector('#cmp-pick');
  if (!box) return;
  const n = st.picked;
  const shift = DEMO ? store.demoShift : 0;
  const items = series.map(s => ({ s, g: data.get(s.id)?.games[n - 1], y: s.points[n - 1]?.[1] })).filter(x => x.g);
  if (!n || !items.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<h3 class="cmp-sub">${n}.ª partida de cada uno</h3><ul class="duel-games">${items.map(({ s, g, y }) =>
    `<li><a href="#/partida/${encodeURIComponent(g.r.id)}" style="border-left:4px solid ${s.color}">${champImg(g.p.champion, 'champ sm', 28)}
      <b>${esc(s.name)}</b> ${esc(champName(g.p.champion))} · <span class="${g.p.win ? 'win-t' : 'loss-t'}">${g.p.win ? 'Victoria' : 'Derrota'}</span>
      <small>${esc(fmtShort.format(g.r.end + shift))} · ${esc(stat.l)} ${esc(stat.f(g.v))}${winOf().n > 1 ? ` (en la gráfica ${esc(stat.f(y))})` : ''} · ${g.p.k}/${g.p.d}/${g.p.a}</small></a></li>`).join('')}</ul>`;
}

function render(root, full = true) {
  if (!store.view && !store.error) { root.innerHTML = `<section class="block">${loadingHtml('Cargando…', 4)}</section>`; return; }
  if (!st.stats) {
    const msg = st.error ? (st.error.code === NO_MATCH_DATA ? esc(st.error.message) : `No se pudo leer stats.json (${esc(st.error.message)}).`) : null;
    root.innerHTML = `<section class="block"><div class="block-head"><h2>Comparar</h2></div>${msg ? `<p class="empty">${msg}</p>` : loadingHtml('Cargando estadísticas…', 4)}</section>`;
    return;
  }
  // Champion names arrive from Data Dragon after the first paint: repaint once they do.
  const names = champName('MonkeyKing');
  if (!full && st.drawn === st.stats && st.names === names && root.querySelector('#cmp-chart')) return;
  st.drawn = st.stats;
  st.names = names;
  const s = st.stats;
  const body = {
    etiquetas: () => labelsHtml(s),
    'cara-a-cara': () => `<div id="cmp-duel">${duelHtml(s)}</div>`,
    duos: () => pairsHtml(s),
    records: () => recordsHtml(s),
    pings: () => pingsHtml(s),
    medias: () => `<div id="cmp-table">${tableHtml(s)}</div>`,
    'partida-a-partida': () => chartShell(),
    roles: () => rolesTableHtml(s),
    campeones: () => champsHtml(s),
    horarios: () => hoursHtml(s),
    rachas: () => streaksHtml(),
  };
  root.innerHTML = `<section class="block cmp-page" aria-labelledby="cmp-h">
      <div class="block-head"><h2 id="cmp-h">Comparar</h2>
        <p class="hint">Los seis frente a frente con todas sus partidas del reto. Para ir sacando el perfil psicológico de cada uno.</p></div>
      ${tablistHtml('cmp', 'Secciones de Comparar', SECTIONS, st.panel)}
      ${SECTIONS.map(x => `<div class="cmp-panel" role="tabpanel" id="cmp-p-${x.id}" aria-labelledby="cmp-t-${x.id}"${x.id === st.panel ? '' : ' hidden'}>
        ${x.hint ? `<p class="hint cmp-lead">${esc(x.hint)}</p>` : ''}${body[x.id]()}</div>`).join('')}
    </section>`;
  root.querySelectorAll('.duel-sel').forEach(el => el.addEventListener('change', onDuel));
  renderChart(root);
  // #/comparar?etiqueta=<id>: open the list of every label on that one. Every repaint until the
  // mount's own load settles applies it again (a repaint rebuilds the closed list).
  if (st.label) {
    const card = root.querySelector(`#lb-${CSS.escape(st.label)}`);
    if (card) {
      card.closest('details').open = true;
      card.classList.add('lb-hit');
      requestAnimationFrame(() => card.scrollIntoView({ block: 'center' }));
    }
  }
}

/* ---------- sections as tabs ---------- */
// One section on screen at a time; the one shown goes in the link (?seccion=<id>).
export const SECTIONS = [
  { id: 'etiquetas', l: 'Etiquetas' },
  { id: 'cara-a-cara', l: 'Cara a cara', hint: 'Elige a dos: todas las estadísticas una contra otra y las partidas en las que coincidieron.' },
  { id: 'duos', l: 'Dúos y rivales', hint: 'Cómo les va a cada pareja cuando caen en el mismo equipo y cuando caen en contra.' },
  { id: 'records', l: 'Récords' },
  { id: 'pings', l: 'Pings', hint: 'Quién echa más «?», quién pide ayuda y quién no abre la boca.' },
  { id: 'medias', l: 'Medias' },
  { id: 'partida-a-partida', l: 'Partida a partida' },
  { id: 'roles', l: 'Roles' },
  { id: 'campeones', l: 'Campeones' },
  { id: 'horarios', l: 'Horarios', hint: 'A qué hora juega cada uno.' },
  { id: 'rachas', l: 'Rachas', hint: 'Victorias y derrotas seguidas en el reto.' },
];

// A tab strip (role="tablist") over panels whose ids are `${prefix}-p-<id>`; shared with the player page.
export function tablistHtml(prefix, label, list, current) {
  return `<div class="cmp-nav" role="tablist" aria-label="${esc(label)}">${list.map(x =>
    `<button type="button" role="tab" id="${prefix}-t-${x.id}" data-panel="${x.id}" aria-controls="${prefix}-p-${x.id}" aria-selected="${x.id === current}" tabindex="${x.id === current ? 0 : -1}">${esc(x.l)}</button>`).join('')}</div>`;
}

// Shows one panel of a tab strip and hides the rest. Returns the panel shown (or null). When the
// strip is stuck to the top (the page was scrolled down), the new panel starts right under it.
export function showPanel(root, prefix, id) {
  const panel = root.querySelector(`#${prefix}-p-${CSS.escape(id)}`);
  if (!panel) return null;
  const tabs = [...root.querySelectorAll(`[id^="${prefix}-t-"][role="tab"]`)];
  const from = tabs.findIndex(t => t.getAttribute('aria-selected') === 'true');
  const to = tabs.findIndex(t => t.dataset.panel === id);
  tabs.forEach(t => {
    const on = t.dataset.panel === id;
    t.setAttribute('aria-selected', on);
    t.tabIndex = on ? 0 : -1;
  });
  root.querySelectorAll(`[id^="${prefix}-p-"][role="tabpanel"]`).forEach(p => { p.hidden = p !== panel; });
  const rail = panel.parentElement.querySelector(':scope > [role="tablist"]');
  if (rail) {
    const cs = getComputedStyle(rail);
    const y = panel.getBoundingClientRect().top + window.scrollY - rail.offsetHeight - (parseFloat(cs.top) || 0) - (parseFloat(cs.marginBottom) || 0);
    if (window.scrollY > y) window.scrollTo(0, Math.max(0, y));
    rail.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }
  // motion.js plays the panel's entrance
  panel.dispatchEvent(new CustomEvent('soloq:panel', { bubbles: true, detail: { dir: to < from ? -1 : 1 } }));
  return panel;
}

// Arrow keys, Home and End move along a tab strip (and show that tab, like a click).
export function tabKey(e, pick) {
  const tab = e.target.closest?.('[role="tab"]');
  if (!tab) return;
  const tabs = [...tab.parentElement.querySelectorAll('[role="tab"]')];
  const i = tabs.indexOf(tab);
  const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (j == null) return;
  e.preventDefault();
  const next = tabs[(j + tabs.length) % tabs.length];
  pick(next.dataset.panel);
  next.focus();
}

// The section a link opens when it does not name one: the label list for ?etiqueta, the duel for
// ?a&b, the averages for ?tabla, the chart for its own options; the labels otherwise.
export function sectionOf(query) {
  const q = query || new URLSearchParams();
  const want = q.get('seccion');
  if (want && SECTIONS.some(x => x.id === want)) return want;
  if (q.get('etiqueta')) return 'etiquetas';
  if (q.get('a') || q.get('b')) return 'cara-a-cara';
  if (q.get('tabla')) return 'medias';
  if (q.get('stat') || q.get('media') || q.get('fechas')) return 'partida-a-partida';
  return 'etiquetas';
}

function setPanel(root, id) {
  if (!SECTIONS.some(x => x.id === id)) return;
  st.panel = id;
  writeQuery();
  showPanel(root, 'cmp', id);
  // the chart draws once its box has a width (motion.js draws its lines in a task later)
  if (id === 'partida-a-partida') renderChart(root);
}

const writeQuery = () => history.replaceState(history.state, '', `#/comparar?seccion=${st.panel}${st.stat !== 'dpm' ? `&stat=${st.stat}` : ''}${st.win !== '5' ? `&media=${st.win}` : ''}${st.range !== 'todo' ? `&fechas=${st.range}` : ''}${st.trange !== 'todo' ? `&tabla=${st.trange}` : ''}${st.a ? `&a=${encodeURIComponent(st.a)}&b=${encodeURIComponent(st.b)}` : ''}`);

function onDuel(e) {
  if (!lastRoot) return;
  if (e.target.id === 'duel-a') st.a = e.target.value; else st.b = e.target.value;
  if (st.a === st.b) st.b = keysOf(st.stats).find(k => k !== st.a);
  st.sharedShown = SHARED_STEP;
  writeQuery();
  redrawDuel()?.querySelector(`#${e.target.id}`)?.focus();
}

function redrawDuel() {
  const box = lastRoot?.querySelector('#cmp-duel');
  if (!box) return null;
  box.innerHTML = duelHtml(st.stats);
  box.querySelectorAll('.duel-sel').forEach(el => el.addEventListener('change', onDuel));
  return box;
}

function pick(root, id, scroll) {
  if (!SERIES.some(s => s.id === id)) return;
  st.stat = id;
  writeQuery();
  root.querySelectorAll('.cmp-picks .seg').forEach(b => { const on = b.dataset.stat === id; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  // a stat name in the averages table opens it in the chart tab
  if (scroll && st.panel !== 'partida-a-partida') setPanel(root, 'partida-a-partida');
  else renderChart(root);
}

let lastRoot = null;
function onKey(e) {
  if (lastRoot && e.target.closest?.('.cmp-page > [role="tablist"]')) tabKey(e, id => setPanel(lastRoot, id));
}
function onClick(e) {
  const tab = e.target.closest('.cmp-page > [role="tablist"] [role="tab"]');
  if (tab && lastRoot) {
    if (tab.dataset.panel !== st.panel) setPanel(lastRoot, tab.dataset.panel);
    return;
  }
  const du = e.target.closest('[data-duel]');
  if (du && lastRoot) {
    [st.a, st.b] = du.dataset.duel.split('|');
    st.sharedShown = SHARED_STEP;
    redrawDuel();
    setPanel(lastRoot, 'cara-a-cara');
    return;
  }
  const sh = e.target.closest('[data-shared]');
  if (sh && lastRoot) {
    st.sharedShown = sh.dataset.shared === 'all' ? Infinity : st.sharedShown + SHARED_STEP;
    redrawDuel();
    return;
  }
  const tr = e.target.closest('[data-trange]');
  if (tr && lastRoot) {
    st.trange = tr.dataset.trange;
    writeQuery();
    const box = lastRoot.querySelector('#cmp-table');
    if (box) box.innerHTML = tableHtml(st.stats);
    return;
  }
  const rg = e.target.closest('[data-range]');
  if (rg && lastRoot) {
    st.range = rg.dataset.range;
    writeQuery();
    lastRoot.querySelectorAll('.cmp-ranges .seg').forEach(b => { const on = b.dataset.range === st.range; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    renderChart(lastRoot);
    return;
  }
  const w = e.target.closest('[data-win]');
  if (w && lastRoot) {
    st.win = w.dataset.win;
    writeQuery();
    lastRoot.querySelectorAll('.cmp-wins .seg').forEach(b => { const on = b.dataset.win === st.win; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    renderChart(lastRoot);
    return;
  }
  const b = e.target.closest('[data-stat]');
  if (b && lastRoot) pick(lastRoot, b.dataset.stat, !b.classList.contains('seg'));
}

export const comparePage = {
  title: 'Comparar',
  mount(root, params) {
    lastRoot = root;
    // The link says the chart and table choices (the defaults when it does not); the duel pair
    // stays from the last visit unless the link names one.
    const q = params.query || new URLSearchParams();
    const want = q.get('stat');
    st.stat = want && SERIES.some(s => s.id === want) ? want : 'dpm';
    const media = q.get('media');
    st.win = media && WINDOWS.some(w => w.id === media) ? media : '5';
    const qa = q.get('a'), qb = q.get('b');
    if (qa) st.a = qa.toLowerCase();
    if (qb) st.b = qb.toLowerCase();
    const fechas = q.get('fechas');
    st.range = fechas && RANGES.some(r => r[0] === fechas) ? fechas : 'todo';
    st.label = q.get('etiqueta') || null;
    const tabla = q.get('tabla');
    st.trange = tabla && RANGES.some(r => r[0] === tabla) ? tabla : 'todo';
    st.panel = sectionOf(q);
    st.drawn = null;
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKey);
    render(root);
    loadStats().then(s => { st.stats = s; st.error = null; }).catch(e => { st.error = e; })
      .finally(() => {
        // false: the stats this visit already painted with are not painted twice
        if (lastRoot === root && mounted(root)) render(root, false);
        st.label = null;
      });
  },
  update(root) {
    loadStats().then(s => {
      if (s !== st.stats) { st.stats = s; st.error = null; }
      if (!mounted(root) || onField(root)) return; // a drop-down may be open: the next repaint does it
      // new games: what is unfolded, the scroll of the tables and the games picked on the chart stay
      const picked = root.querySelector('#cmp-pick')?.innerHTML;
      keepUi(root, () => {
        render(root, false);
        const box = root.querySelector('#cmp-pick');
        if (box && picked && !box.innerHTML) box.innerHTML = picked;
      });
    }).catch(() => {});
  },
  unmount() {
    if (st.chart) { st.chart.destroy(); st.chart = null; }
    lastRoot?.removeEventListener('click', onClick);
    lastRoot?.removeEventListener('keydown', onKey);
    lastRoot = null;
  },
};
