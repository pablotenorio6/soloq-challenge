// Broadcast choreography. Presentation only: it never changes text for good,
// never adds content and does nothing with prefers-reduced-motion.
// The page is painted by the app's JS on every route change and every data refresh, so a MutationObserver
// on #main picks up what appears; each choreography runs once per visit to a route (a refresh repaints silently).

const main = document.getElementById('main');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const WINDOW_MS = 6000; // after this long a visit counts as settled: later repaints are data refreshes
const OUT = 'cubic-bezier(.2, .8, .2, 1)';

let visitStart = performance.now();
let done = new Set();
let tabClick = 0;
let filterAt = 0; // a history filter was just changed: the list deals in again

/* ---------- decoration (always on, also with reduced motion) ---------- */
// The tower paints the position block in the player's colour: the colour lives on the row's avatar.
function decorate() {
  main.querySelectorAll('#board tbody tr, .pl-id').forEach(el => {
    const c = el.querySelector('.avatar')?.style.getPropertyValue('--c');
    if (c && el.style.getPropertyValue('--c') !== c) el.style.setProperty('--c', c);
  });
}

/* ---------- numbers that count up to their own text ---------- */
// Spanish formats: 8,1 · +420 · −10 · 27.687 · 74% · 16,6 k · +480 LP · 12 kills. Only a figure (with at most
// a short unit after it) counts; any other text («Pentakill», «Top 3», a name) is left alone.
// A count lasts at most COUNT_MS and runs once per element: two steps that reach the same figure
// (the awards) used to start a second count from the first one's half-written number and end on it.
const NUM = /^([+\-−]?)(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?(\s?%|\s?k|\s(?:LP|[a-záéíóúñ]{1,10}(?: [a-záéíóúñ]{1,10})?))?$/;
const COUNT_MS = 500;
const counted = new WeakSet();
function countUp(el, delay = 0, dur = COUNT_MS) {
  dur = Math.min(dur, COUNT_MS);
  if (el.children.length || counted.has(el)) return;
  counted.add(el);
  const text = el.textContent;
  const m = text.trim().match(NUM);
  if (!m) return;
  const [, sign, intPart, dec = '', suffix = ''] = m;
  const dots = intPart.includes('.');
  const target = Number(intPart.replace(/\./g, '') + (dec ? '.' + dec : ''));
  if (!Number.isFinite(target) || target === 0) return;
  const lead = text.slice(0, text.indexOf(text.trim()));
  const fmt = v => {
    const fixed = v.toFixed(dec.length);
    let [i, d] = fixed.split('.');
    if (dots) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return lead + sign + i + (d ? ',' + d : '') + suffix;
  };
  let written = fmt(0);
  el.textContent = written;
  const t0 = performance.now() + delay;
  const step = now => {
    if (el.textContent !== written) return; // the app repainted it: hands off
    const k = Math.min(1, Math.max(0, (now - t0) / dur));
    const e = 1 - Math.pow(1 - k, 3);
    written = k >= 1 ? text : fmt(target * e);
    el.textContent = written;
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// counts once the element scrolls into view
const counter = new IntersectionObserver(entries => {
  entries.forEach(en => {
    if (!en.isIntersecting) return;
    counter.unobserve(en.target);
    countUp(en.target, Number(en.target.dataset.aDelay || 0));
  });
}, { threshold: .5 });
function countWhenSeen(els, delay = 0) {
  els.forEach((el, i) => { el.dataset.aDelay = String(delay + i * 40); counter.observe(el); });
}

/* ---------- captions: the slanted bar leads, the headline wipes in after it ---------- */
const captions = new IntersectionObserver(entries => {
  entries.forEach(en => {
    if (!en.isIntersecting) return;
    captions.unobserve(en.target);
    en.target.animate([
      { clipPath: 'inset(-20% 100% -20% -6%)' },
      { clipPath: 'inset(-20% -6% -20% -6%)' },
    ], { duration: 620, easing: 'cubic-bezier(.7, 0, .2, 1)', fill: 'backwards' });
  });
}, { threshold: .6 });

/* ---------- things that light up when their table scrolls in ---------- */
const lights = new IntersectionObserver(entries => {
  entries.forEach(en => {
    if (!en.isIntersecting) return;
    lights.unobserve(en.target);
    en.target._light?.();
  });
}, { threshold: .25 });
function whenSeen(el, fn) { el._light = fn; lights.observe(el); }

/* ---------- helpers ---------- */
const slideIn = (el, delay, from = -36, dur = 520) => el.animate([
  { transform: `translateX(${from}px)`, opacity: 0 },
  { transform: 'none', opacity: 1 },
], { duration: dur, delay, easing: OUT, fill: 'backwards' });

const wipe = (el, delay = 0, dur = 560) => el.animate([
  { clipPath: 'inset(0 100% 0 0)' },
  { clipPath: 'inset(0 0 0 0)' },
], { duration: dur, delay, easing: 'cubic-bezier(.7, 0, .2, 1)', fill: 'backwards' });

const grow = (el, delay, dur = 700, origin = 'left') => {
  el.style.transformOrigin = `${origin} center`;
  return el.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: dur, delay, easing: OUT, fill: 'backwards' });
};

/* ---------- choreographies, one per thing on screen ---------- */
const STEPS = [
  // home: the timing tower builds row by row, cell after cell, like a TV graphic
  intro('tower', () => main.querySelectorAll('#board tbody tr'), rows => {
    rows.forEach((tr, i) => {
      [...tr.children].forEach((td, j) => slideIn(td, 120 + i * 85 + j * 18, j ? -24 : -48, j ? 460 : 520));
    });
    countWhenSeen([...main.querySelectorAll('#board .big')], 300);
  }),
  // home: the climb, each avatar travels from where it started to where it is now
  intro('race', () => main.querySelectorAll('.race .lane-track .avatar'), avatars => {
    avatars.forEach((av, i) => {
      const track = av.closest('.lane-track');
      const start = track.querySelector('.lane-start');
      const bar = track.querySelector('.lane-bar');
      const tag = track.querySelector('.lane-tag');
      const delay = 200 + i * 90;
      if (start && av.style.left) {
        av.animate([{ left: start.style.left }, { left: av.style.left }], { duration: 1100, delay, easing: OUT, fill: 'backwards' });
      }
      if (bar) {
        const down = bar.classList.contains('down');
        bar.animate([
          { clipPath: down ? 'inset(0 0 0 100%)' : 'inset(0 100% 0 0)' },
          { clipPath: 'inset(0 0 0 0)' },
        ], { duration: 1100, delay, easing: OUT, fill: 'backwards' });
      }
      if (tag) tag.animate([{ opacity: 0, translate: '-8px 0' }, { opacity: 1, translate: '0 0' }], { duration: 380, delay: delay + 900, easing: OUT, fill: 'backwards' });
    });
  }),
  // home: «El parte» comes on air when it scrolls in: the breaking-news bar, then the ticker (portada group, below)
  ['lead', () => main.querySelectorAll('#news .news-item'), items => whenSeen(items[0].closest('#news'), () => newsIn())],
  // the evolution chart lines draw themselves
  ['lines', () => main.querySelectorAll('#chart .g-line, .chart .g-line'), lines => {
    whenSeen(lines[0].closest('.chart') || lines[0], () => lines.forEach((l, i) => {
      const len = l.getTotalLength?.() || 0;
      if (!len) return;
      l.animate([{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0 }],
        { duration: 1300, delay: i * 70, easing: 'cubic-bezier(.4, 0, .2, 1)' });
    }));
  }],
  // big figures count up when seen (the home awards count in their own step, p-awards)
  ['awards', () => main.querySelectorAll('.pl-tiles .stat b, .pl-swing b, .mm-total b, .pk-total'), els => countWhenSeen([...els])],
  // history: the results ticker deals its rows in (partidas group, below)
  ['mrows', () => main.querySelectorAll('.mlist > li, .recent > li'), rows => {
    if (rows[0].closest('.mlist')) historyIn(rows);
    else whenSeen(rows[0].parentElement, () => rows.slice(0, 12).forEach((r, i) => slideIn(r, i * 45, -20, 420)));
  }],
  ['days', () => main.querySelectorAll('#days .day-stack'), stacks => whenSeen(stacks[0].closest('.days'), () => daysIn(stacks))],
  // match: the result caption, the player cards and the team sheets (partidas group, below)
  ['match-head', () => main.querySelectorAll('.mh-title'), () => matchHeadIn()],
  // live game: the win-chance bar splits from the middle, the rows and the lane duels come in (partidas group, below)
  ['live-game', () => main.querySelectorAll('.lg-hero'), () => liveGameIn()],
  // score help: the weights table fills like a heat map
  ['nota', () => main.querySelectorAll('.nota-table'), tables => whenSeen(tables[0], () => notaIn(tables[0]))],
  // pickem, compare and clips (comparar group, below)
  ['pk', () => main.querySelectorAll('.pk-order .pk-row'), rows => pickemOpenIn(rows)],
  ['pk-board', () => main.querySelectorAll('.pk-board tbody tr'), rows => pickemBoardIn(rows)],
  ['cmp-labels', () => main.querySelectorAll('.cmp-labels:not(.lb-grid) > .cmp-card'), cards => labelsIn(cards)],
  ['cmp', () => main.querySelectorAll('.cmp-table'), tables => tables.forEach(t => whenSeen(t, () => flashBest(t)))],
  ['heat', () => main.querySelectorAll('.heat'), tables => tables.forEach(t => whenSeen(t, () => {
    t.querySelectorAll('tbody tr').forEach((tr, r) => tr.querySelectorAll('td').forEach((td, c) => td.animate([
      { opacity: 0, transform: 'scaleY(.2)' }, { opacity: 1, transform: 'none' },
    ], { duration: 360, delay: (r + c) * 22, easing: OUT, fill: 'backwards' })));
  }))],
  ['duel', () => main.querySelectorAll('#cmp-duel .duel'), ([duel]) => whenSeen(duel, () => duelIn(duel))],
  ['clips', () => main.querySelectorAll('.clips > .clip'), cards => clipsIn(cards)],
  // player page: trend bars grow
  ['trends', () => main.querySelectorAll('.tr-bar > span, .role i span'), bars => {
    // on the player page the bars sit in a tab: they grow when that tab is first shown
    const host = bars[0].closest('[role="tabpanel"], .block') || bars[0];
    whenSeen(host, () => bars.forEach((b, i) => grow(b, i * 20, 650)));
  }],
  // home live games, awards and head to head; the player header; the rules (portada group, below)
  ...portadaSteps(),
];

/* ---------- partidas group: history, match, replay, live game, score help ---------- */
const fadeIn = (el, delay, dur = 420) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, delay, easing: 'ease-out', fill: 'backwards' });

// History: each day strip wipes in like a lower third, then its games deal in under it; the result
// plate drops into place and the score ticks up to its value. `quick` answers a filter change.
function historyIn(items, quick = false) {
  let t = quick ? 0 : 80;
  items.slice(0, quick ? 8 : 12).forEach(li => {
    if (li.classList.contains('mday')) { wipe(li, t, quick ? 360 : 520); t += quick ? 60 : 140; return; }
    slideIn(li, t, quick ? -14 : -26, quick ? 320 : 460);
    li.querySelectorAll('.ment-res').forEach(s => {
      s.style.transformOrigin = 'center top';
      s.animate([{ transform: 'scaleY(0)' }, { transform: 'none' }], { duration: 380, delay: t + 120, easing: OUT, fill: 'backwards' });
    });
    li.querySelectorAll('.ment-score .score').forEach(el => countUp(el, t + 160, quick ? 400 : 500));
    t += quick ? 35 : 55;
  });
}

// Games per day: the stacks rise from the axis, left to right.
function daysIn(stacks) {
  stacks.forEach((s, i) => s.animate([{ clipPath: 'inset(100% 0 0 0)' }, { clipPath: 'inset(0 0 0 0)' }],
    { duration: 620, delay: i * 28, easing: OUT, fill: 'backwards' }));
}

// Match header: the result caption wipes in (captions), then the meta line, the player cards and their scores.
function matchHeadIn() {
  const meta = main.querySelector('.mh-meta');
  if (meta) fadeIn(meta, 380);
  main.querySelectorAll('.mh-card').forEach((c, i) => wipe(c, 300 + i * 110, 620));
  main.querySelectorAll('.mh-card .score').forEach((el, i) => countUp(el, 620 + i * 110, 500));
  const stars = main.querySelector('.mh-stars');
  if (stars) fadeIn(stars, 700);
  const panel = main.querySelector('#m-panel');
  if (panel) panelContentIn(panel, 500);
}

// Team sheets: each side's five rows slide in from its own edge of the screen, the damage bars fill
// and the scores tick up; it starts when that sheet scrolls into view.
function sheetsIn(panel, delay = 0) {
  panel.querySelectorAll('.team').forEach((team, k) => {
    const from = team.classList.contains('red') ? 34 : -34;
    whenSeen(team, () => {
      const d0 = k === 0 ? delay : 0;
      team.querySelectorAll('.team-objs .obj').forEach((o, i) => fadeIn(o, d0 + i * 50, 360));
      team.querySelectorAll('.prow:not(.prow-h)').forEach((r, i) => {
        slideIn(r, d0 + 120 + i * 60, from, 480);
        r.querySelectorAll('.hbar span').forEach(b => grow(b, d0 + 320 + i * 60, 700));
        r.querySelectorAll('.c-score .score').forEach(el => countUp(el, d0 + 300 + i * 60, 500));
      });
    });
  });
  const awards = panel.querySelector('.mt-awards-list');
  if (awards) whenSeen(awards, () => awards.querySelectorAll('li').forEach((li, i) => wipe(li, i * 45, 460)));
}

// Replay: the scorebug teams come in from their sides, the clock drops in, the map opens from the centre.
function replayIn(panel) {
  panel.querySelectorAll('.rp-team').forEach(t => slideIn(t, 60, t.classList.contains('red') ? 40 : -40, 520));
  const clock = panel.querySelector('.rp-clock');
  if (clock) clock.animate([{ transform: 'translateY(-14px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, delay: 220, easing: OUT, fill: 'backwards' });
  const map = panel.querySelector('.rp-map');
  if (map) map.animate([{ clipPath: 'circle(0% at 50% 50%)' }, { clipPath: 'circle(75% at 50% 50%)' }], { duration: 900, delay: 150, easing: 'cubic-bezier(.6, 0, .2, 1)', fill: 'backwards' });
  [...panel.querySelectorAll('.rp-side-head, .rp-ctrl, .rp-legend')].forEach((el, i) => fadeIn(el, 400 + i * 80));
}

// What a match tab shows when it opens (first visit or a tab click).
function panelContentIn(panel, delay = 0) {
  if (panel.querySelector('.prow')) return sheetsIn(panel, delay);
  if (panel.querySelector('.rp')) return replayIn(panel);
  [...panel.children].slice(0, 6).forEach((el, i) => wipe(el, delay + i * 70, 480));
  const lines = [...panel.querySelectorAll('.g-line')];
  lines.forEach((l, i) => {
    const len = l.getAnimations().length ? 0 : l.getTotalLength?.() || 0;
    if (len) l.animate([{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0 }],
      { duration: 1100, delay: delay + 150 + i * 30, easing: 'cubic-bezier(.4, 0, .2, 1)' });
  });
}

// Live game: the win-chance bar splits from the middle to its real share, then each side's ten rows
// come in from their own edge, the lane duels' edge bars fill and the team table rows follow.
function liveGameIn() {
  const kicker = main.querySelector('.lg-kicker');
  if (kicker) fadeIn(kicker, 0, 360);
  const us = main.querySelector('.lg-hero-us');
  if (us) slideIn(us, 420, -24, 480);
  const b = main.querySelector('.lg-pred-bar .b');
  if (b && b.style.width) {
    b.animate([{ width: '50%' }, { width: b.style.width }], { duration: 700, delay: 550, easing: 'cubic-bezier(.6, 0, .2, 1)', fill: 'backwards' });
    main.querySelectorAll('.lg-pred-bar span').forEach(s => countUp(s, 550, 500));
  }
  main.querySelectorAll('.lg-team').forEach(team => whenSeen(team, () => {
    const from = team.classList.contains('red') ? 30 : -30;
    team.querySelectorAll('.lg-row').forEach((r, i) => slideIn(r, 60 + i * 70, from, 480));
  }));
  const lanes = main.querySelector('.lg-lanes');
  if (lanes) whenSeen(lanes, () => lanes.querySelectorAll('.lg-lane').forEach((l, i) => {
    wipe(l, i * 90, 520);
    l.querySelectorAll('.lg-edge span').forEach(s => grow(s, 300 + i * 90, 800));
  }));
  const cmp = main.querySelector('.lg-cmp.wide');
  if (cmp) whenSeen(cmp, () => cmp.querySelectorAll('tbody tr').forEach((tr, i) => fadeIn(tr, i * 45, 360)));
}

// Score help: the weight cells light up in a diagonal wave.
function notaIn(table) {
  table.querySelectorAll('tbody tr').forEach((tr, r) => tr.querySelectorAll('.w-cell').forEach(c => {
    const col = c.closest('td').cellIndex;
    c.animate([{ opacity: 0, transform: 'scale(.4)' }, { opacity: 1, transform: 'none' }], { duration: 380, delay: (r + col) * 30, easing: OUT, fill: 'backwards' });
  }));
}

// after a tab click on the match page, the new panel comes in the way that tab's content asks for
function panelIn() {
  const panel = main.querySelector('#m-panel');
  if (!panel) return;
  panelContentIn(panel);
}

function captionsIn() {
  main.querySelectorAll('h2:not([data-a-cap]), .chart-block h3:not([data-a-cap])').forEach(h => {
    h.dataset.aCap = '1';
    captions.observe(h);
  });
}

/* ---------- driver ---------- */
let queued = false;
function run() {
  queued = false;
  decorate();
  if (reduce.matches) return;
  const now = performance.now();
  // a tab whose content is still loading (the timeline) waits for it, up to a few seconds
  if (tabClick && now - tabClick < 3000 && !/^Cargando/.test(main.querySelector('#m-panel .empty')?.textContent || '')) { tabClick = 0; panelIn(); }
  if (filterAt && now - filterAt < 800) { filterAt = 0; historyIn([...main.querySelectorAll('.mlist > li')], true); }
  if (now - visitStart > WINDOW_MS) return;
  if (main.querySelector('.loading')) return; // skeleton still up: wait for the real content
  captionsIn();
  for (const [key, find, fn] of STEPS) {
    if (done.has(key)) continue;
    const els = find();
    if (!els.length) continue;
    done.add(key);
    try { fn([...els]); } catch (e) { /* decoration must never break the page */ }
  }
}
const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(run); } };

new MutationObserver(schedule).observe(main, { childList: true, subtree: true });
window.addEventListener('hashchange', () => {
  // a tab inside the match page rewrites the hash with replaceState (no event), so this is a real navigation
  visitStart = performance.now();
  done = new Set();
  schedule();
});
// Capture phase: it runs before the page's own handler switches the tab, so a click on the tab that is
// already open (nothing will repaint) does not leave the window open for an unrelated repaint to replay.
main.addEventListener('click', e => {
  const tab = e.target.closest('.mtabs [role="tab"]');
  if (tab) tabClick = tab.getAttribute('aria-selected') === 'true' ? 0 : performance.now();
}, true);
main.addEventListener('click', e => {
  if (e.target.closest('#fbox .rchip, #f-clear, #f-clear2')) filterAt = performance.now();
});
main.addEventListener('change', e => { if (e.target.closest('#fbox')) filterAt = performance.now(); });

// the light sweep across the masthead, once per page load
if (!reduce.matches) document.querySelector('.masthead')?.classList.add('swept');
schedule();

/* ---------- comparar group: compare, pickem, clips ---------- */
const POP = 'cubic-bezier(.3, 1.5, .5, 1)';
const pop = (el, delay, dur = 420) => el.animate([{ transform: 'scale(.3)', opacity: 0 }, { transform: 'none', opacity: 1 }],
  { duration: dur, delay, easing: POP, fill: 'backwards' });

// Compare, labels: each player's card comes on like a name plate, then its emoji stamps pop in.
function labelsIn(cards) {
  cards.forEach((c, i) => {
    wipe(c, 120 + i * 90, 560);
    c.querySelectorAll('.cmp-emoji').forEach((e, j) => pop(e, 420 + i * 90 + j * 55));
  });
}

// Compare tables: the best value of each row flashes in the «best» yellow, the «fastest lap» of a timing screen.
function flashBest(t) {
  t.querySelectorAll('tbody tr').forEach((tr, i) => tr.querySelectorAll('td.best').forEach(td => td.animate([
    { boxShadow: 'inset 0 0 0 80px var(--best)', color: 'var(--on-best)' },
    { boxShadow: 'inset 3px 0 0 var(--best)' },
  ], { duration: 900, delay: 120 + i * 45, easing: 'ease-out', fill: 'backwards' })));
}

// Head to head: the two sides come in from their edges, the score ticks up, every row's bars meet
// at the split and the winner's plate wipes in. `quick` answers a new pick of players.
function duelIn(duel, quick = false) {
  const d = quick ? 0 : 120;
  duel.querySelectorAll('.duel-side').forEach(s => slideIn(s, d, s.classList.contains('r') ? 34 : -34, 460));
  duel.querySelectorAll('.duel-score b').forEach(b => countUp(b, d + 120, 700));
  duel.querySelectorAll('.duel-row').forEach((row, i) => {
    const t = d + 180 + i * (quick ? 18 : 28);
    row.querySelectorAll('.duel-bar i').forEach((b, k) => grow(b, t, 620, k ? 'right' : 'left'));
    row.querySelectorAll('.duel-v.won').forEach(v => wipe(v, t + 320, 340));
  });
}

// The chart's lines draw again after a change of stat, dates or smoothing.
function redrawLines(box) {
  box?.querySelectorAll('.g-line').forEach((l, i) => {
    const len = l.getTotalLength?.() || 0;
    if (len) l.animate([{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0 }],
      { duration: 800, delay: i * 50, easing: 'cubic-bezier(.4, 0, .2, 1)' });
  });
}

// Pickem, open: the close plate wipes in, the order builds like the tower, the side cards slide from the right.
function pickemOpenIn(rows) {
  const close = main.querySelector('.pk-close');
  if (close) wipe(close, 60, 620);
  rows.forEach((r, i) => slideIn(r, 160 + i * 70, -30, 460));
  main.querySelectorAll('.pk-side > .pk-card').forEach((c, i) => slideIn(c, 260 + i * 110, 30, 520));
}

// Pickem, reveal: the board builds cell by cell like the tower, the bars run and the points tick up;
// each bet's name strip wipes in when it scrolls into view.
function pickemBoardIn(rows) {
  rows.forEach((tr, i) => {
    [...tr.children].forEach((td, j) => slideIn(td, 120 + i * 80 + j * 16, j ? -20 : -44, j ? 420 : 500));
    tr.querySelectorAll('.pk-bar').forEach(b => grow(b, 320 + i * 80, 900));
    tr.querySelectorAll('.big').forEach(b => countUp(b, 300 + i * 80, 900));
  });
  main.querySelectorAll('.pk-bets > *').forEach(card => whenSeen(card, () => {
    const head = card.querySelector('.pk-bet-head, .pk-side-h');
    if (head) wipe(head, 0, 520);
    card.querySelectorAll('.pk-mark.hit').forEach((m, i) => pop(m, 300 + i * 40, 380));
  }));
}

// Clips: the screens switch on one after another (wipe), the platform tag slides, the play button pops.
function clipsIn(cards) {
  cards.slice(0, 9).forEach((c, i) => {
    wipe(c, 80 + i * 90, 560);
    const tag = c.querySelector('.clip-platform');
    if (tag) slideIn(tag, 420 + i * 90, -24, 380);
    const play = c.querySelector('.clip-play');
    if (play) pop(play, 520 + i * 90);
  });
}

// What the user does on these pages: a new duel builds again, the chart redraws, the table re-flashes,
// a clip that starts playing opens from the centre line like a screen switching on. The page's own
// handlers run after these (registered later on #main), so the effect waits a task.
const later = fn => setTimeout(() => { if (!reduce.matches) fn(); }, 0);
main.addEventListener('change', e => {
  if (e.target.closest('.duel-sel')) later(() => { const d = main.querySelector('#cmp-duel .duel'); if (d) duelIn(d, true); });
});
main.addEventListener('click', e => {
  if (reduce.matches) return;
  if (e.target.closest('[data-duel]')) later(() => { const d = main.querySelector('#cmp-duel .duel'); if (d) whenSeen(d, () => duelIn(d, true)); });
  else if (e.target.closest('[data-stat], [data-range], [data-win]')) later(() => redrawLines(main.querySelector('#cmp-chart')));
  else if (e.target.closest('[data-trange]')) later(() => { const t = main.querySelector('#cmp-table .cmp-table'); if (t) flashBest(t); });
  const play = e.target.closest('[data-play]');
  if (play) {
    const card = play.closest('.clip');
    later(() => card?.querySelector('.clip-media.playing iframe')?.animate([{ clipPath: 'inset(49% 0 49% 0)' }, { clipPath: 'inset(0 0 0 0)' }],
      { duration: 460, easing: 'cubic-bezier(.7, 0, .2, 1)' }));
  }
});

// A section tab of Compare or the player page: the new panel slides in from the side of the tab
// picked (right when moving right along the rail) and the chart tab draws its lines. Its tables,
// duel and heat map still light up the first time they are seen (the whenSeen steps above).
function panelSwitchIn(panel, dir = 1) {
  done.add('lines'); // the lines of a chart drawn by the tab are drawn here, not again by the visit's step
  panel.animate([{ opacity: 0, transform: `translateX(${dir * 22}px)` }, { opacity: 1, transform: 'none' }],
    { duration: 300, easing: OUT });
  panel.querySelectorAll('.g-line').forEach((l, i) => {
    const len = l.getAnimations().length ? 0 : l.getTotalLength?.() || 0;
    if (len) l.animate([{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0 }],
      { duration: 800, delay: 120 + i * 50, easing: 'cubic-bezier(.4, 0, .2, 1)' });
  });
}
main.addEventListener('soloq:panel', e => { const p = e.target; later(() => { if (p.isConnected && !p.hidden) panelSwitchIn(p, e.detail?.dir || 1); }); });

/* ---------- portada group: home, player page, rules ---------- */
// An intro that survives a repaint. The home page is painted once with what state.json says and again
// as soon as the champion names arrive (a live player's line changes), which used to replace the
// tower rows and the race lanes mid-animation and cut the intro short. While an intro is still
// playing, if its elements are replaced it runs again on the new ones, fast-forwarded to where it was.
const INTRO_MS = 2500;
const intros = new Map(); // key -> { t0, els, find, fn }
function intro(key, find, fn) {
  return [key, find, els => { intros.set(key, { t0: performance.now(), els, find, fn }); fn(els); }];
}
new MutationObserver(() => {
  if (reduce.matches) return;
  for (const [key, it] of intros) {
    const elapsed = performance.now() - it.t0;
    if (elapsed > INTRO_MS) { intros.delete(key); continue; }
    if (it.els[0]?.isConnected) continue;
    const els = [...it.find()];
    if (!els.length) continue;
    it.els = els;
    const before = new Set(document.getAnimations());
    try { it.fn(els); } catch (e) { /* decoration must never break the page */ }
    for (const a of document.getAnimations()) if (!before.has(a)) a.currentTime = (a.currentTime || 0) + elapsed;
  }
}).observe(main, { childList: true, subtree: true });
window.addEventListener('hashchange', () => intros.clear());
// A plate with a slanted or cut clip-path wipes in from its left edge keeping its own shape
// (an inset() wipe would snap to the polygon at the end); plates without one use the plain wipe.
function plateIn(el, delay = 0, dur = 560) {
  const cp = getComputedStyle(el).clipPath;
  if (!cp || !cp.startsWith('polygon(')) return wipe(el, delay, dur);
  const from = cp.slice(8, -1).split(',').map(pt => {
    pt = pt.trim();
    const x = pt.startsWith('calc(') ? pt.slice(0, pt.indexOf(')') + 1) : pt.split(' ')[0];
    return `0px ${pt.slice(x.length).trim()}`;
  });
  return el.animate([{ clipPath: `polygon(${from.join(', ')})` }, { clipPath: cp }],
    { duration: dur, delay, easing: 'cubic-bezier(.7, 0, .2, 1)', fill: 'backwards' });
}

function portadaSteps() {
  return [
    // home, live games: each on-air plate wipes in and its red label flashes once
    intro('p-live', () => main.querySelectorAll('#live-games .lgc'), cards => cards.forEach((c, i) => {
      plateIn(c, 80 + i * 140, 640);
      c.querySelectorAll('.live-label').forEach(l => l.animate([{ transform: 'scale(1.3)', filter: 'brightness(1.8)' }, { transform: 'none', filter: 'none' }],
        { duration: 520, delay: 560 + i * 140, easing: OUT, fill: 'backwards' }));
    })),
    // home, awards: the plates wipe in row by row when the grid scrolls in (queried then: stats.json may repaint them)
    ['p-awards', () => main.querySelectorAll('#awards'), ([box]) => whenSeen(box, () => {
      const cards = [...box.querySelectorAll('.award:not([hidden])')];
      cards.forEach((c, i) => plateIn(c, Math.floor(i / 4) * 160 + (i % 4) * 70, 520));
      countWhenSeen([...box.querySelectorAll('.award-value')], 300);
    })],
    // home, head to head: the plates wipe in, each name sliding in from its own side
    // (the grid is kept: a repaint before it scrolls in replaces the cards, not the grid)
    ['p-h2h', () => main.querySelectorAll('#h2h .h2h-card'), ([first]) => { const grid = first.parentElement; whenSeen(grid, () => {
      grid.querySelectorAll('.h2h-card').forEach((c, i) => {
        plateIn(c, i * 110, 520);
        const [a, b] = c.querySelectorAll('.h2h-who > .award-win');
        if (a) slideIn(a, 260 + i * 110, -20, 420);
        if (b) slideIn(b, 260 + i * 110, 20, 420);
      });
    }); }],
    // player: the driver card wipes in with its colour, the name slides after it, the figures follow
    // cell by cell and the season's results flip in left to right. Waits for stats.json: the first
    // paint of the header is replaced when it arrives.
    ['p-player', () => (main.querySelector('#pl-stats .pl-group') ? main.querySelectorAll('.pl-id') : []), ([card]) => {
      plateIn(card, 60, 700);
      const av = card.querySelector('.avatar');
      if (av) av.animate([{ transform: 'scale(.4) rotate(-20deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 560, delay: 260, easing: OUT, fill: 'backwards' });
      const title = card.querySelector('.pl-title');
      if (title) slideIn(title, 320, -40, 560);
      const tiles = [...main.querySelectorAll('.pl-tiles .stat')];
      tiles.forEach((t, i) => slideIn(t, 480 + i * 60, -18, 420));
      countWhenSeen(tiles.map(t => t.querySelector('b')).filter(Boolean), 520);
      main.querySelectorAll('.form-all a').forEach((a, i) => a.animate([{ transform: 'scaleY(0)', opacity: 0 }, { transform: 'none', opacity: 1 }],
        { duration: 260, delay: 820 + i * 22, easing: OUT, fill: 'backwards' }));
    }],
    // player: the records light up in order when they scroll in; the challenge records last, in the «best» yellow
    ['p-recs', () => main.querySelectorAll('.pl-recs'), ([list]) => whenSeen(list, () => {
      list.querySelectorAll('li').forEach((li, i) => wipe(li, i * 35, 420));
      list.querySelectorAll('li.rec-top a').forEach((a, i) => a.animate([{ boxShadow: 'inset 0 0 0 80px var(--best)' }, { boxShadow: 'inset 0 0 0 0 var(--best)' }],
        { duration: 900, delay: 500 + i * 80, easing: 'ease-out', fill: 'backwards' }));
    })],
    // rules: the start and finish plates, then each rule's number block drops in before its text
    ['p-rules', () => main.querySelectorAll('.rules > .rule'), rules => {
      main.querySelectorAll('.rules-dates > div').forEach((d, i) => plateIn(d, 80 + i * 140, 600));
      rules.forEach((r, i) => {
        const t = 380 + i * 130;
        plateIn(r, t, 520);
        const n = r.querySelector('.rule-n');
        if (n) n.animate([{ transform: 'translateY(-40%)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, delay: t + 200, easing: OUT, fill: 'backwards' });
      });
    }],
    // rules: the punishment flashes red once when it scrolls in
    ['p-punish', () => main.querySelectorAll('.punish'), ([p]) => whenSeen(p, () => {
      plateIn(p, 0, 560);
      p.animate([{ boxShadow: 'inset 0 0 0 200px var(--loss)' }, { boxShadow: 'inset 0 0 0 0 var(--loss)' }], { duration: 900, delay: 420, easing: 'ease-out', fill: 'backwards' });
      const tag = p.querySelector('.last-tag');
      if (tag) tag.animate([{ transform: 'scale(1.6)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, delay: 380, easing: OUT, fill: 'backwards' });
    })],
  ];
}

// «El parte»: the breaking-news bar wipes across, then the ticker items come in from the right in reading order.
function newsIn() {
  const items = [...main.querySelectorAll('#news .news-item')];
  items.forEach((li, i) => {
    const a = li.querySelector('a');
    if (!a) return;
    if (li.classList.contains('lead')) plateIn(a, 0, 700);
    else slideIn(a, 420 + i * 70, 28, 440);
  });
}

// Evolution chart: hovering or focusing a legend name keeps that player's line and fades the rest.
// Presentation of what the user points at; it also works with reduced motion (CSS drops the fade).
function chartFocus(e) {
  const chart = main.querySelector('#chart');
  if (!chart) return;
  const item = e.type === 'pointerover' || e.type === 'focusin' ? e.target.closest('.legend-item') : null;
  const c = item ? item.style.getPropertyValue('--c').trim() : '';
  chart.classList.toggle('has-focus', !!c);
  chart.querySelectorAll('.g-line, .g-dot').forEach(el => el.classList.toggle('is-focus', !!c && (el.style.stroke === c || el.style.fill === c)));
}
['pointerover', 'pointerout', 'focusin', 'focusout'].forEach(type => main.addEventListener(type, e => {
  if (e.target.closest?.('#legend')) chartFocus(e);
}));
