// Live game page (#/directo/<gameId>): the ten players of a game a challenge player is in right now,
// from data/live/<gameId>.json (written by the collector every pass while the game lasts; the browser
// never talks to Riot). Hero with the skin splash and the estimated win chance, both teams player by
// player (rank, champion mastery, recent form, tags), lane duels, team comparison and how it is
// computed. The file is read again on every collector pass; once the game is over it is gone and the
// page points to the stored match.
import {
  esc, store, DEMO, POS_ES, ago, liveMinute, queueName, playerByKey, playerLink, matchHref, loadingHtml,
  tierClass, rankName, avatar, fmtInt, stateReady,
} from './shared.js';
import { request } from './fresh.js';
import { keepUi } from './keep.js';
import { loadSets, champImg, champByKey, champName, spellIcon, runeIcon, skinTileUrl, skinSplashUrl } from './ddragon.js';
import { buildGame, fmtPoints, fmtPct, fmtDec, scoreLabel, CLASS_ES } from './live-model.js';
import { DD_WAIT_MS } from './matches.js';

const ROUTE = 'directo';
const SIDE = { 100: { name: 'Equipo azul', cls: 'blue' }, 200: { name: 'Equipo rojo', cls: 'red' } };
const st = { id: null, doc: null, error: null, gone: false, checked: null, loading: false, dd: false, sig: '' };

/* ---------- data ---------- */
const file = id => `data/${DEMO ? 'demo/live' : 'live'}/${id}.json`;

// Demo dates are shifted like demo.json (shiftDemo in shared.js) so the game looks live.
function shift(doc) {
  const d = store.demoShift || 0;
  if (!DEMO || !d) return doc;
  const iso = s => (s ? new Date(Date.parse(s) + d).toISOString() : s);
  doc.seenAt = iso(doc.seenAt); doc.gameStart = iso(doc.gameStart); doc.firstSeenAt = iso(doc.firstSeenAt);
  for (const p of doc.participants || []) {
    for (const g of p.form?.games || []) if (g.end) g.end += d;
    if (p.mastery?.lastPlayTime) p.mastery.lastPlayTime += d;
  }
  return doc;
}

async function fetchDoc(root, id) {
  st.loading = true;
  try {
    await stateReady(); // demo dates need store.demoShift
    const res = await request(`${file(id)}?t=${Date.now()}`, { read: 'json' });
    if (st.id !== id) return;
    if (res.status === 404) { st.gone = true; st.doc = null; st.error = null; }
    else if (!res.ok) throw new Error(`HTTP ${res.status}`);
    else { st.doc = shift(res.body); st.gone = false; st.error = null; }
  } catch (e) {
    if (st.id !== id) return;
    if (!st.doc) st.error = `No se pudo cargar la partida (${esc(e.message)}).`;
  } finally {
    st.loading = false;
  }
  if (root.dataset.route === ROUTE) paint(root);
}

/* ---------- small pieces ---------- */
const sideOf = id => SIDE[id] || { name: `Equipo ${id}`, cls: 'blue' };
const winCls = x => (x == null ? '' : x >= 0.55 ? 'up' : x < 0.45 ? 'down' : '');
const tierSpan = r => `<b class="lg-tier ${tierClass(r?.tier)}">${esc(rankName(r))}</b>`;

// Skin art URLs that Data Dragon does not have (new skins, chromas): the base skin is used for them
// from then on, so a repaint does not ask for the missing image again.
const missing = new Set();

function tile(p, size = 64) {
  const base = skinTileUrl(p.championId, 0);
  const skin = skinTileUrl(p.championId, p.skin);
  const url = missing.has(skin) ? base : skin;
  const name = champName(champByKey(p.championId)?.id || '') || 'Campeón';
  return url
    ? `<img class="lg-tile" src="${esc(url)}"${url !== base ? ` data-fallback="${esc(base)}"` : ''} alt="${esc(name)}" width="${size}" height="${size}" loading="lazy">`
    : `<span class="lg-tile"></span>`;
}

// Some skins (new ones, chromas) have no art on Data Dragon: fall back to the champion's base skin.
// shared.js hides any image that fails (class «broken»); once the base skin loads it is shown again.
window.addEventListener('error', e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.fallback) return;
  const fb = img.dataset.fallback;
  missing.add(img.getAttribute('src'));
  delete img.dataset.fallback;
  img.addEventListener('load', () => img.classList.remove('broken'), { once: true });
  img.src = fb;
}, true);

function formDots(f) {
  if (!f.n) return '';
  // oldest → newest, left to right; the newest has a ring
  const dots = [...f.games].reverse().map((g, i, a) => {
    const champ = champByKey(g.championId)?.name || champName(g.champion || '') || '';
    const t = `${g.win ? 'Victoria' : 'Derrota'}${champ ? ` con ${champ}` : ''}: ${g.k}/${g.d}/${g.a}${g.pos ? ` · ${POS_ES[g.pos] || ''}` : ''}${g.end ? ` · ${ago(g.end)}` : ''}`;
    return `<i class="${g.win ? 'w' : 'l'}${i === a.length - 1 ? ' last' : ''}" title="${esc(t)}"></i>`;
  }).join('');
  return `<span class="lg-dots" aria-label="${esc(`${f.wins} victorias de ${f.n}`)}">${dots}</span>`;
}

function tagHtml(tags, max = 99) {
  const shown = tags.slice(0, max);
  const more = tags.length - shown.length;
  return `<span class="lg-tags">${shown.map(t => `<span class="lg-tag ${t.tone}"${t.title ? ` title="${esc(t.title)}"` : ''}>${esc(t.text)}</span>`).join('')}${more > 0 ? `<span class="lg-tag info" title="${esc(tags.slice(max).map(t => t.text).join(' · '))}">+${more}</span>` : ''}</span>`;
}

function seasonCell(m, at) {
  const s = m.season;
  if (!m.rankRead && !m.key) return `<span class="lg-cell"><small>Temporada</small><span class="muted">Leyendo…</span></span>`;
  if (!s) {
    return `<span class="lg-cell"><small>Temporada</small><b class="lg-tier t-none">Sin clasificar</b>${m.flex ? `<span class="lg-sub">Flex: ${esc(rankName(m.flex))}</span>` : ''}</span>`;
  }
  return `<span class="lg-cell"><small>Temporada</small>${tierSpan(s)} <span class="lg-lp">${fmtInt.format(s.lp)} LP</span>
    <span class="lg-wr"><span class="lg-bar" style="--v:${Math.round((s.wr || 0) * 100)}%"><i></i></span><b class="${winCls(s.wr)}">${fmtPct(s.wr)}</b> <span class="muted">${s.wins}V ${s.losses}D</span></span></span>`;
}

function champCell(m, at) {
  const ms = m.mastery, f = m.recent;
  const champ = champByKey(m.championId)?.name || 'Campeón';
  if (!m.masteryRead) return `<span class="lg-cell"><small>${esc(champ)}</small><span class="muted">Leyendo…</span></span>`;
  const grades = ms?.grades?.length ? `<span class="lg-grades" title="Notas de sus últimas partidas con ${esc(champ)} (hito de temporada de Riot)">${ms.grades.slice(-5).map(g => `<i class="g-${esc(g[0])}">${esc(g)}</i>`).join('')}</span>` : '';
  const last = ms?.lastPlayTime ? `jugado ${ago(ms.lastPlayTime)}` : '';
  const recent = f.n ? `${f.champ.n} de sus últimas ${f.n}${f.champ.n ? ` (${f.champ.wins}V)` : ''}` : '';
  const head = ms
    ? `<b class="lg-mlvl" title="Nivel de maestría">M${ms.level}</b> <b>${fmtPoints(ms.points)}</b> <span class="muted">pts</span>${ms.rank ? ` <span class="lg-sub">· su ${ms.rank}.º</span>` : ''}`
    : '<b class="down">Sin maestría</b>';
  const top = (m.top || []).filter(t => t.championId && champByKey(t.championId));
  const tops = top.length ? `<span class="lg-top3"><span class="lg-sub">Sus más jugados</span>${top.map(t => {
    const c = champByKey(t.championId);
    return `<span title="${esc(`${c.name}: maestría ${t.level}, ${fmtPoints(t.points)} puntos`)}">${champImg(c.id, 'lg-mini', 20)}</span>`;
  }).join('')}${m.champions ? `<span class="lg-sub">· ${m.champions} campeones</span>` : ''}</span>` : '';
  return `<span class="lg-cell"><small>${esc(champ)}</small><span>${head}</span><span class="lg-sub">${esc([recent, last].filter(Boolean).join(' · '))}</span>${grades}${tops}</span>`;
}

function formCell(m) {
  const f = m.recent;
  if (!f.known) return `<span class="lg-cell"><small>Forma</small><span class="muted">Se rellena en las próximas actualizaciones</span></span>`;
  if (!f.n && f.expected) return `<span class="lg-cell"><small>Forma</small><span class="muted">Descargando sus ${f.expected} últimas partidas: salen en las próximas actualizaciones</span></span>`;
  if (!f.n) return `<span class="lg-cell"><small>Forma</small><span class="muted">Sin partidas de soloQ recientes</span></span>`;
  const label = f.source === 'challenge' ? 'En el reto' : `Últimas ${f.n}`;
  return `<span class="lg-cell"><small>${label}${f.complete ? '' : ' (cargando)'}</small>${formDots(f)}
    <span class="lg-sub"><b class="${winCls(f.wr)}">${fmtPct(f.wr)}</b> · KDA <b>${fmtDec(f.kda)}</b> <span class="muted">${fmtDec(f.k)}/${fmtDec(f.d)}/${fmtDec(f.a)}</span></span></span>`;
}

function playerRow(m, at) {
  const nameHtml = m.me ? playerLink(m.me, esc(m.me.name), 'plain') : esc(m.game);
  const sub = m.me ? esc(m.riotId) : `<span class="muted">#${esc(m.tag)}</span>`;
  const keystone = m.perks?.ids?.[0];
  const lvl = m.level ? `<span class="lg-lvl" title="Nivel de invocador">Nv. ${m.level}</span>` : '';
  const champ = champByKey(m.championId)?.name || '';
  return `<li class="lg-row${m.key ? ' ours' : ''}" style="${m.me ? `--c:${m.me.color}` : ''}">
    <span class="lg-who">
      <span class="lg-pic">${tile(m)}${m.role ? `<i class="lg-role">${esc(POS_ES[m.role] || '')}</i>` : ''}</span>
      <span class="lg-kit">${spellIcon(m.spells?.[0])}${spellIcon(m.spells?.[1])}${keystone ? runeIcon(keystone, 'ico lg-key') : '<span class="ico"></span>'}${runeIcon(m.perks?.sub, 'ico rune2')}</span>
      <span class="lg-name"><span class="lg-n">${nameHtml}</span><span class="lg-rid">${sub} ${lvl}</span><span class="lg-champ">${esc(champ)}</span></span>
    </span>
    ${tagHtml(m.tags, 6)}
    <span class="lg-stats">${seasonCell(m, at)}${champCell(m, at)}${formCell(m)}</span>
  </li>`;
}

function teamBlock(t, g, at) {
  const side = sideOf(t.id);
  const ours = t.ours.length ? ` · ${t.ours.map(p => p.me ? playerLink(p.me) : esc(p.name)).join(' y ')}` : '';
  const bans = t.bans.length
    ? `<span class="lg-bans" title="Baneos">${t.bans.map(b => champImg(champByKey(b.championId)?.id || '', 'ban', 24)).join('')}</span>`
    : '';
  const p = g.win?.[t.id];
  return `<section class="lg-team ${side.cls}" aria-label="${esc(side.name)}">
    <div class="lg-team-head">
      <h3><span class="side-dot"></span>${esc(side.name)}${ours}</h3>
      <span class="lg-team-meta">${p != null ? `<b class="${winCls(p)}">${fmtPct(p)}</b> de ganar · ` : ''}media <b>${esc(t.rankAvgName)}</b>${t.seasonWr != null ? ` · ${fmtPct(t.seasonWr)} en la temporada` : ''}</span>
      ${bans}
    </div>
    <ol class="lg-list">${t.parts.map(m => playerRow(m, at)).join('')}</ol>
  </section>`;
}

/* ---------- lanes and teams compared ---------- */
function laneRow(l) {
  const a = l.a, b = l.b;
  const metric = (label, va, vb, fmt, better = 'high') => {
    const has = va != null && vb != null;
    const aWins = has && (better === 'high' ? va > vb : va < vb), bWins = has && (better === 'high' ? vb > va : vb < va);
    return `<tr><td class="${aWins ? 'win' : ''}">${fmt(va, a)}</td><th>${label}</th><td class="${bWins ? 'win' : ''}">${fmt(vb, b)}</td></tr>`;
  };
  const rank = (v, m) => (m.season ? esc(rankName(m.season)) : 'Sin clasificar');
  const pct = v => fmtPct(v);
  const pts = v => (v == null ? '—' : fmtPoints(v));
  const kda = v => fmtDec(v);
  const edge = Math.round(l.edge * 100);
  const lead = edge >= 58 ? `Ventaja de ${esc(a.name)}` : edge <= 42 ? `Ventaja de ${esc(b.name)}` : 'Igualado';
  const nm = m => (m.me ? playerLink(m.me) : esc(m.game));
  return `<article class="lg-lane">
    <header><span class="lg-lane-role">${esc(POS_ES[l.role])}</span><b class="lg-lane-lead">${lead}</b></header>
    <div class="lg-vs">
      <span class="lg-vs-side blue">${tile(a, 44)}<span><b>${nm(a)}</b><small>${esc(champByKey(a.championId)?.name || '')}</small></span></span>
      <span class="lg-vs-x">vs</span>
      <span class="lg-vs-side red">${tile(b, 44)}<span><b>${nm(b)}</b><small>${esc(champByKey(b.championId)?.name || '')}</small></span></span>
    </div>
    <div class="lg-edge" title="Estimación con rango, temporada, forma y experiencia con el campeón"><span style="width:${edge}%"></span></div>
    <table class="lg-cmp"><tbody>
      ${metric('Rango', a.season?.score ?? null, b.season?.score ?? null, rank)}
      ${metric('Temporada', a.season?.wr ?? null, b.season?.wr ?? null, pct)}
      ${metric('Maestría', a.masteryRead ? (a.mastery?.points || 0) : null, b.masteryRead ? (b.mastery?.points || 0) : null, pts)}
      ${metric('Forma', a.recent.n ? a.recent.wr : null, b.recent.n ? b.recent.wr : null, pct)}
      ${metric('KDA', a.recent.n ? a.recent.kda : null, b.recent.n ? b.recent.kda : null, kda)}
    </tbody></table>
  </article>`;
}

function compareTeams(g) {
  const [a, b] = g.teams;
  const row = (label, va, vb, fmt, better = 'high', hint = '') => {
    const has = va != null && vb != null && va !== vb;
    const aw = has && (better === 'high' ? va > vb : va < vb), bw = has && !aw;
    return `<tr${hint ? ` title="${esc(hint)}"` : ''}><td class="${aw ? 'win' : ''}">${fmt(va, a)}</td><th>${label}</th><td class="${bw ? 'win' : ''}">${fmt(vb, b)}</td></tr>`;
  };
  const names = list => list.map(p => esc(p.name)).join(', ');
  const comp = t => {
    if (t.physical == null) return '';
    const ad = Math.round(t.physical * 100);
    const classes = Object.entries(t.classes).sort((x, y) => y[1] - x[1]).map(([c, n]) => `${n} ${CLASS_ES[c] || c}`).join(' · ');
    return `<div class="lg-comp"><span class="lg-dmg" title="Reparto aproximado del daño según los campeones (Data Dragon)"><i style="width:${ad}%"></i></span>
      <span class="lg-sub"><i class="lg-sw ad" aria-hidden="true"></i>${ad}% físico <i class="lg-sw ap" aria-hidden="true"></i>${100 - ad}% mágico${ad >= 75 ? ' · <b class="down">casi todo físico</b>' : ad <= 25 ? ' · <b class="down">casi todo mágico</b>' : ''}</span><span class="lg-sub">${esc(classes)}</span></div>`;
  };
  return `<div class="lg-vsteams">
    <table class="lg-cmp wide"><thead><tr><th class="blue"><span class="side-dot"></span>${esc(sideOf(a.id).name)}</th><th></th><th class="red"><span class="side-dot"></span>${esc(sideOf(b.id).name)}</th></tr></thead><tbody>
      ${row('Probabilidad de ganar', g.win?.[a.id], g.win?.[b.id], v => `<b>${fmtPct(v)}</b>`, 'high', 'Estimación orientativa de la web, no de Riot')}
      ${row('Rango medio', a.rankAvg, b.rankAvg, (v, t) => `${esc(scoreLabel(v))}${t.rankedCount < 5 ? ` <small class="muted">(${t.rankedCount} con rango)</small>` : ''}`)}
      ${row('Victorias en la temporada', a.seasonWr, b.seasonWr, (v, t) => `${fmtPct(v)} <small class="muted">${fmtInt.format(t.seasonGames)} partidas</small>`)}
      ${row('Forma reciente', a.formWr, b.formWr, (v, t) => `${fmtPct(v)} <small class="muted">${t.formGames} partidas</small>`)}
      ${row('Maestría media con su campeón', a.masteryAvg, b.masteryAvg, v => fmtPoints(v == null ? null : Math.round(v)))}
      ${row('Primera vez con el campeón', a.firstTimers.length, b.firstTimers.length, (v, t) => `${v} <small class="muted">${names(t.firstTimers)}</small>`, 'low')}
      ${row('Mains u OTP', a.mains.length, b.mains.length, (v, t) => `${v} <small class="muted">${names(t.mains)}</small>`)}
      ${row('En racha (3+ victorias)', a.hot.length, b.hot.length, (v, t) => `${v} <small class="muted">${names(t.hot)}</small>`)}
      ${row('En racha de derrotas', a.tilt.length, b.tilt.length, (v, t) => `${v} <small class="muted">${names(t.tilt)}</small>`, 'low')}
      ${row('¿Smurfs?', a.smurfs.length, b.smurfs.length, (v, t) => `${v} <small class="muted">${names(t.smurfs)}</small>`)}
      ${row('Jugadores en dúo', a.duos, b.duos, v => String(v))}
    </tbody></table>
    <div class="lg-comps"><div><h4>Composición · ${esc(sideOf(a.id).name)}</h4>${comp(a)}</div><div><h4>Composición · ${esc(sideOf(b.id).name)}</h4>${comp(b)}</div></div>
  </div>`;
}

/* ---------- page ---------- */
function headline(g) {
  const ours = g.parts.filter(p => p.me);
  if (!ours.length) return 'Partida en directo';
  const byTeam = g.teams.map(t => t.parts.filter(p => p.me).map(p => p.me.name)).filter(x => x.length);
  if (byTeam.length === 2) return `${byTeam[0].join(' y ')} contra ${byTeam[1].join(' y ')}`;
  const names = byTeam[0];
  return names.length === 1 ? `La partida de ${names[0]}` : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}, juntos`;
}

function progressLine(doc) {
  const pr = doc.progress || {};
  if (!doc.analysis) return 'Esta cola no es clasificatoria: se enseña lo que trae la partida (campeones, hechizos, runas y baneos), sin pedir más datos a Riot.';
  if (pr.done) return 'Análisis completo: rango, maestría y últimas partidas de los diez.';
  const parts = [`rango ${pr.rank}/${pr.players}`, `maestría ${pr.mastery}/${pr.players}`, `historial ${pr.form}/${pr.players}`];
  return `Análisis en marcha (${parts.join(' · ')}): se completa solo en las próximas actualizaciones, cada pocos minutos.`;
}

// The skin's splash, checked once with an Image: shown when it loads, the base splash if it does not exist.
// Until then the header has no picture, so only one splash is downloaded when the skin has art.
const splashOk = new Set();
const probing = new Set();
function splashUrl(p) {
  const base = skinSplashUrl(p.championId, 0);
  const skin = skinSplashUrl(p.championId, p.skin);
  if (!skin || skin === base || missing.has(skin)) return base ? `url('${base}')` : '';
  if (splashOk.has(skin)) return `url('${skin}')`;
  if (!probing.has(skin)) {
    probing.add(skin);
    const show = url => { const el = document.querySelector('.lg-hero'); if (el) el.style.setProperty('--splash', `url('${url}')`); };
    const probe = new Image();
    probe.onload = () => { splashOk.add(skin); show(skin); };
    probe.onerror = () => { missing.add(skin); if (base) show(base); };
    probe.src = skin;
  }
  return '';
}

function hero(g, live) {
  const doc = g.doc;
  const ours = g.parts.find(p => p.me) || g.parts[0];
  const splash = ours ? splashUrl(ours) : '';
  const seen = Date.parse(doc.seenAt);
  const min = liveMinute({ gameLength: doc.gameLength, gameStart: doc.gameStart, seen });
  const when = min == null ? 'en la pantalla de carga' : `min ${min} aprox.`;
  const [a, b] = g.teams;
  const pa = g.win?.[a?.id];
  const pred = pa != null ? `<div class="lg-pred" role="img" aria-label="${esc(`Probabilidad estimada: ${sideOf(a.id).name} ${fmtPct(pa)}, ${sideOf(b.id).name} ${fmtPct(1 - pa)}`)}">
      <div class="lg-pred-labels"><span class="blue">${esc(sideOf(a.id).name)}${a.ours.length ? ` · ${esc(a.ours.map(p => p.name).join(' y '))}` : ''}</span><span class="red">${esc(sideOf(b.id).name)}${b.ours.length ? ` · ${esc(b.ours.map(p => p.name).join(' y '))}` : ''}</span></div>
      <div class="lg-pred-bar"><span class="b" style="width:${Math.round(pa * 100)}%">${fmtPct(pa)}</span><span class="r">${fmtPct(1 - pa)}</span></div>
      <p class="lg-pred-note">Estimación de la web con rango, temporada, forma reciente y experiencia con el campeón. Orientativa: el emparejamiento de Riot ya busca equipos parejos.</p>
    </div>` : '';
  const ourCards = g.parts.filter(p => p.me).map(p => `<span class="lg-hero-me" style="--c:${p.me.color}">${avatar(p.me)}<span><b>${esc(p.me.name)}</b><small>${esc(champByKey(p.championId)?.name || '')}${p.role ? ` · ${esc(POS_ES[p.role])}` : ''}</small></span></span>`).join('');
  return `<section class="lg-hero"${splash ? ` style="--splash:${esc(splash)}"` : ''}>
    <div class="lg-hero-in">
      <p class="lg-kicker"><span class="live-dot on" aria-hidden="true"></span><span class="live-label">En directo</span> · ${esc(queueName(doc.queueId))}${live?.soloQ === false ? ' (no cuenta para el reto)' : ''} · ${esc(when)} · visto ${esc(ago(seen))}</p>
      <h1>${esc(headline(g))}</h1>
      <div class="lg-hero-us">${ourCards}</div>
      ${pred}
    </div>
  </section>`;
}

function body(g) {
  const at = Date.parse(g.doc.seenAt) || Date.now();
  const two = g.teams.length === 2;
  const nav = `<nav class="lg-nav" aria-label="Secciones"><a href="#lg-teams">Equipos</a>${two && g.lanes.length ? '<a href="#lg-lanes">Duelos por línea</a>' : ''}${two ? '<a href="#lg-vs">Comparativa</a>' : ''}<a href="#lg-how">Cómo se calcula</a></nav>`;
  return `${nav}
    <section class="block lg-sec" id="lg-teams"><div class="block-head"><h2>Los diez jugadores</h2><p class="hint">${esc(progressLine(g.doc))}</p></div>
      <div class="lg-teams">${g.teams.map(t => teamBlock(t, g, at)).join('')}</div></section>
    ${two && g.lanes.length ? `<section class="block lg-sec" id="lg-lanes"><div class="block-head"><h2>Duelos por línea</h2><p class="hint">Cada uno contra su rival de línea. Los roles los deduce la web (aporreo, hechizos, el campeón y las últimas partidas de cada uno), Riot no los da hasta que acaba.</p></div>
      <div class="lg-lanes">${g.lanes.map(laneRow).join('')}</div></section>` : ''}
    ${two ? `<section class="block lg-sec" id="lg-vs"><div class="block-head"><h2>Equipo contra equipo</h2></div>${compareTeams(g)}</section>` : ''}
    <section class="block lg-sec" id="lg-how"><div class="block-head"><h2>Cómo se calcula</h2></div>
      <ul class="lg-how">
        <li><b>De dónde sale.</b> El recolector del reto ve la partida en la API de espectador de Riot y, en cada actualización (cada 2-3 minutos mientras alguien juega), pide para cada jugador su rango y su maestría (una vez por partida) y después sus últimas partidas de soloQ, poco a poco y con un tope para no pasarse del límite de la clave. La web solo lee lo que publica; tu navegador nunca habla con Riot.</li>
        <li><b>Etiquetas.</b> «Main» y «OTP»: su campeón con más maestría o el que más juega últimamente (40% y 70% de sus partidas). «Primera vez»: menos de 1.500 puntos de maestría. «¿Smurf?»: nivel bajo o muy pocas partidas con muchísimas victorias. «Dúo»: dos del mismo equipo que han jugado juntos al menos 2 de sus últimas partidas. «Ya jugó con…»: se cruzó con alguien del reto en una partida guardada.</li>
        <li><b>Probabilidad y duelos.</b> Rango en puntos (100 por división) más un empujón por las victorias de la temporada, la forma de las últimas partidas y la experiencia con el campeón. Es una estimación para picarse, no una predicción de Riot.</li>
        <li><b>Runas.</b> Riot solo da la runa clave y las dos ramas mientras se juega; la página entera sale en el detalle de la partida cuando acaba.</li>
        <li><b>Privacidad.</b> Solo lo público de Riot (Riot ID y estadísticas). Cuando la partida acaba, este análisis se borra.</li>
      </ul></section>`;
}

function goneHtml(id) {
  const mid = [...(store.view?.byMatch?.keys() || [])].find(k => k.endsWith(`_${id}`));
  return `<section class="block"><div class="block-head"><h2>Esta partida ya ha terminado</h2></div>
    <p class="empty">El análisis en directo se borra al acabar la partida. ${mid ? `<a href="${matchHref(mid)}">Ver cómo fue</a>` : 'Si era de soloQ, aparecerá en el <a href="#/partidas">historial</a> en unos minutos.'}</p></section>`;
}

function paint(root) {
  const id = st.id;
  let html;
  if (st.error) html = `<section class="block"><div class="block-head"><h2>Partida en directo</h2></div><p class="empty">${st.error} <a href="#/">Volver a la portada</a></p></section>`;
  else if (st.gone) html = goneHtml(id);
  else if (!st.doc || (!st.dd && !st.ddWaited)) html = `<section class="block">${loadingHtml('Cargando la partida en directo…', 5)}</section>`;
  else {
    const live = (store.state?.live || []).find(e => String(e.gameId) === id);
    const g = buildGame(st.doc, { at: Date.parse(st.doc.seenAt) || Date.now(), playerByKey });
    st.title = headline(g);
    document.dispatchEvent(new Event('soloq:title'));
    html = `${hero(g, live)}<div class="lg-body">${body(g)}</div>`;
  }
  if (html === st.sig) return;
  st.sig = html;
  keepUi(root, () => { root.innerHTML = `<div class="lg">${html}</div>`; });
}

function update(root) {
  if (root.dataset.route !== ROUTE || !st.id) return;
  const checked = store.state?.meta?.checkedAt || null;
  // (a failed read is tried again on the next repaint)
  if (checked && (checked !== st.checked || st.error) && /^\d+$/.test(st.id) && !st.loading) {
    const first = st.checked == null;
    st.checked = checked;
    if (!first || !st.doc) fetchDoc(root, st.id);
  }
  paint(root);
}

export const liveGamePage = {
  get title() { return st.title || 'Partida en directo'; },
  mount(root, params) {
    const id = String(params.id || '');
    Object.assign(st, { id, doc: null, error: null, gone: false, checked: null, loading: false, sig: '', title: null, ddWaited: false });
    if (!/^\d{1,20}$/.test(id)) { st.error = `«${esc(id)}» no es una partida válida.`; paint(root); return; }
    if (!st.dd) stateReady().then(() => loadSets('champion', 'summoner', 'runesReforged')).then(() => { st.dd = true; if (st.id === id) paint(root); });
    // Data Dragon slow or hung: paint without names and icons after DD_WAIT_MS (they repaint when they arrive)
    clearTimeout(st.ddTimer);
    if (!st.dd) st.ddTimer = setTimeout(() => { if (st.id !== id) return; st.ddWaited = true; if (root.dataset.route === ROUTE) paint(root); }, DD_WAIT_MS);
    st.checked = store.state?.meta?.checkedAt || null;
    fetchDoc(root, id);
    paint(root);
  },
  update,
  unmount() { st.id = null; },
};

