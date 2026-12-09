// SVG charts without libraries, shared by the match page and later by the player page and the replay.
//
// lineChart(box, opts) draws one or more series over a numeric x axis (minutes, usually) with a
// crosshair + tooltip on hover/touch, redraws itself when the box changes width and returns
// { setCursor(x), destroy() }. setCursor draws a vertical marker (for a replay time bar).
//
// opts = {
//   series: [{ id, name, color, points: [[x, y], ...], emphasis?: true, muted?: true, dash?: true }],
//   x: { fmt: v => label, step?: number },       // tick every `step` units (auto if missing)
//   y: { fmt: v => label, zero?: true },         // zero: always include 0 and draw it as baseline
//   diverging: { pos: color, neg: color, posLabel, negLabel },  // single series: fill above/below 0
//   height: { wide: 300, narrow: 230 }, label: 'aria label',
//   tip: (x, rows) => html,                      // optional custom tooltip; rows = [{ s, y }]
//   onPick: x => {}                              // optional: click/tap on the plot gives the x under it
// }
let uid = 0;

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// "Nice" tick step for a range so that there are about `target` ticks.
export function niceStep(range, target = 5) {
  if (!(range > 0)) return 1;
  const raw = range / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}

function valueAt(points, x) {
  // points sorted by x; exact match or the last point before x
  let v = null;
  for (const [px, py] of points) { if (px <= x) v = py; else break; }
  return v;
}

export function lineChart(box, opts) {
  const id = `lc${++uid}`;
  let width = 0, cursorX = null, geo = null;
  box.classList.add('lc');

  function draw() {
    const W = Math.max(280, Math.floor(box.clientWidth || 600));
    width = W;
    const narrow = W < 560;
    const H = (narrow ? opts.height?.narrow : opts.height?.wide) || (narrow ? 230 : 300);
    const all = opts.series.flatMap(s => s.points);
    if (!all.length) { box.innerHTML = '<p class="empty">Sin datos para esta gráfica.</p>'; return; }
    const xs = all.map(p => p[0]), ys = all.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    let y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (opts.y?.zero) { y0 = Math.min(0, y0); y1 = Math.max(0, y1); }
    if (opts.diverging) { const m = Math.max(Math.abs(y0), Math.abs(y1)) || 1; y0 = -m; y1 = m; }
    if (y1 === y0) y1 = y0 + 1;
    const yStep = niceStep(y1 - y0, narrow ? 4 : 5);
    y0 = Math.floor(y0 / yStep) * yStep; y1 = Math.ceil(y1 / yStep) * yStep;
    const yLabels = [];
    for (let v = y0; v <= y1 + yStep / 2; v += yStep) yLabels.push(v);
    const fmtY = opts.y?.fmt || (v => String(v));
    const labelW = Math.max(...yLabels.map(v => fmtY(v).length)) * 6.6 + 12;
    const m = { l: Math.max(34, labelW), r: 14, t: 12, b: 28 };
    const X = x => m.l + (x1 === x0 ? 0 : (x - x0) / (x1 - x0)) * (W - m.l - m.r);
    const Y = y => m.t + (1 - (y - y0) / (y1 - y0)) * (H - m.t - m.b);
    geo = { W, H, m, X, x0, x1 };
    const out = [];

    for (const v of yLabels) {
      const y = Y(v).toFixed(1);
      out.push(`<line class="g-grid${v === 0 && (opts.y?.zero || opts.diverging) ? ' zero' : ''}" x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}"/>`);
      out.push(`<text class="g-label" x="${m.l - 8}" y="${(+y + 4).toFixed(1)}" text-anchor="end">${esc(fmtY(v))}</text>`);
    }
    const xStep = opts.x?.step || niceStep(x1 - x0, narrow ? 4 : 8);
    const fmtX = opts.x?.fmt || (v => String(v));
    for (let v = Math.ceil(x0 / xStep) * xStep; v <= x1; v += xStep) {
      out.push(`<text class="g-label" x="${X(v).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(fmtX(v))}</text>`);
    }

    const path = pts => pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
    if (opts.diverging && opts.series[0]) {
      const s = opts.series[0], d = opts.diverging;
      const pts = s.points;
      const area = `${path(pts)}L${X(pts[pts.length - 1][0]).toFixed(1)},${Y(0).toFixed(1)}L${X(pts[0][0]).toFixed(1)},${Y(0).toFixed(1)}Z`;
      out.push(`<defs><clipPath id="${id}-pos"><rect x="0" y="0" width="${W}" height="${Y(0)}"/></clipPath>
        <clipPath id="${id}-neg"><rect x="0" y="${Y(0)}" width="${W}" height="${H}"/></clipPath></defs>`);
      out.push(`<path class="g-area" d="${area}" clip-path="url(#${id}-pos)" style="fill:${d.pos}"/>`);
      out.push(`<path class="g-area" d="${area}" clip-path="url(#${id}-neg)" style="fill:${d.neg}"/>`);
      out.push(`<path class="g-line" d="${path(pts)}" clip-path="url(#${id}-pos)" style="stroke:${d.pos}"/>`);
      out.push(`<path class="g-line" d="${path(pts)}" clip-path="url(#${id}-neg)" style="stroke:${d.neg}"/>`);
      if (d.posLabel) out.push(`<text class="g-side" x="${m.l + 8}" y="${m.t + 14}">${esc(d.posLabel)}</text>`);
      if (d.negLabel) out.push(`<text class="g-side" x="${m.l + 8}" y="${H - m.b - 8}">${esc(d.negLabel)}</text>`);
    } else {
      // muted first, emphasised last so they sit on top
      const order = [...opts.series].sort((a, b) => (a.muted ? 0 : a.emphasis ? 2 : 1) - (b.muted ? 0 : b.emphasis ? 2 : 1));
      for (const s of order) {
        if (!s.points.length) continue;
        const cls = (s.muted ? ' muted' : s.emphasis ? ' strong' : '') + (s.dash ? ' dash' : '');
        out.push(`<path class="g-line${cls}" d="${path(s.points)}" style="stroke:${s.color}"/>`);
        if (!s.muted) {
          const last = s.points[s.points.length - 1];
          out.push(`<circle class="g-dot" cx="${X(last[0]).toFixed(1)}" cy="${Y(last[1]).toFixed(1)}" r="${s.emphasis ? 5 : 4}" style="fill:${s.color}"/>`);
        }
      }
    }
    out.push(`<line class="g-cursor" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" visibility="hidden"/>`);
    out.push(`<line class="g-guide" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" visibility="hidden"/>`);
    out.push(`<rect class="g-hover" x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent"/>`);
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" tabindex="0" aria-label="${esc(`${opts.label || 'Gráfica'}. Flechas izquierda y derecha para recorrerla${opts.onPick ? ', Intro para ver esas partidas' : ''}.`)}">${out.join('')}</svg><div class="tip" hidden></div>`;
    wire();
    if (cursorX != null) setCursor(cursorX);
  }

  function wire() {
    const svg = box.querySelector('svg'), tip = box.querySelector('.tip'), guide = svg.querySelector('.g-guide');
    const xsAll = [...new Set(opts.series.flatMap(s => s.points.map(p => p[0])))].sort((a, b) => a - b);
    const hide = () => { tip.hidden = true; guide.setAttribute('visibility', 'hidden'); shown = null; };
    let shown = null; // the x value the tooltip is on, shared by pointer and keyboard
    const move = e => {
      const { W, m, x0, x1 } = geo;
      const r = svg.getBoundingClientRect();
      const px = (e.clientX - r.left) * (W / r.width);
      if (px < m.l - 6 || px > W - m.r + 6) { hide(); return; }
      const xv = x0 + ((px - m.l) / (W - m.l - m.r)) * (x1 - x0);
      let near = xsAll[0];
      for (const x of xsAll) if (Math.abs(x - xv) < Math.abs(near - xv)) near = x;
      showAt(near);
    };
    const showAt = near => {
      const { W, X } = geo;
      const r = svg.getBoundingClientRect();
      shown = near;
      const gx = X(near);
      guide.setAttribute('x1', gx); guide.setAttribute('x2', gx); guide.setAttribute('visibility', 'visible');
      const rows = opts.series.map(s => ({ s, y: valueAt(s.points, near) })).filter(rw => rw.y != null);
      const fmtX = opts.x?.fmt || (v => String(v)), fmtY = opts.y?.fmt || (v => String(v));
      tip.innerHTML = opts.tip ? opts.tip(near, rows) : `<div class="tip-date">${esc(fmtX(near))}</div>` + rows
        .sort((a, b) => b.y - a.y)
        .map(rw => `<div class="tip-row${rw.s.emphasis ? ' strong' : rw.s.muted ? ' faint' : ''}"><span class="dot" style="--c:${rw.s.color}"></span><span>${esc(rw.s.name)}</span><span>${esc(fmtY(rw.y))}</span></div>`).join('');
      tip.hidden = false;
      const left = (gx / W) * r.width, tw = tip.offsetWidth;
      tip.style.left = `${left + 14 + tw > r.width ? Math.max(0, left - 14 - tw) : left + 14}px`;
    };
    // Keyboard: the chart is focusable; arrows walk the points, Home/End jump, Enter picks, Escape hides.
    svg.addEventListener('keydown', e => {
      if (!xsAll.length) return;
      const i = shown == null ? -1 : xsAll.indexOf(shown);
      let next = null;
      if (e.key === 'ArrowRight') next = xsAll[Math.min(xsAll.length - 1, i + 1)];
      else if (e.key === 'ArrowLeft') next = xsAll[i < 0 ? xsAll.length - 1 : Math.max(0, i - 1)];
      else if (e.key === 'Home') next = xsAll[0];
      else if (e.key === 'End') next = xsAll[xsAll.length - 1];
      else if (e.key === 'Escape') { hide(); return; }
      else if (e.key === 'Enter' && opts.onPick && shown != null) { e.preventDefault(); opts.onPick(shown); return; }
      if (next == null) return;
      e.preventDefault();
      showAt(next);
    });
    svg.addEventListener('blur', () => hide());
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerdown', move);
    // A finger "leaves" the moment it lifts, which used to hide the tooltip the tap had just opened:
    // on touch the tooltip stays until the next tap outside the chart (see outside()).
    svg.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') hide(); });
    hideTip = hide;
    if (opts.onPick) {
      svg.style.cursor = 'pointer';
      svg.addEventListener('click', e => {
        const { W, m, x0, x1 } = geo;
        const r = svg.getBoundingClientRect();
        const px = (e.clientX - r.left) * (W / r.width);
        if (px < m.l - 6 || px > W - m.r + 6) return;
        opts.onPick(Math.min(x1, Math.max(x0, x0 + ((px - m.l) / (W - m.l - m.r)) * (x1 - x0))));
      });
    }
  }
  let hideTip = null;
  const outside = e => { if (hideTip && !box.contains(e.target)) hideTip(); };
  document.addEventListener('pointerdown', outside);

  function setCursor(x) {
    cursorX = x;
    const line = box.querySelector('.g-cursor');
    if (!line || !geo) return;
    if (x == null) { line.setAttribute('visibility', 'hidden'); return; }
    const gx = geo.X(Math.min(Math.max(x, geo.x0), geo.x1));
    line.setAttribute('x1', gx); line.setAttribute('x2', gx); line.setAttribute('visibility', 'visible');
  }

  draw();
  const obs = new ResizeObserver(() => {
    if (Math.abs(Math.floor(box.clientWidth) - width) > 4) draw();
  });
  obs.observe(box);
  return { setCursor, redraw: draw, destroy() { obs.disconnect(); document.removeEventListener('pointerdown', outside); box.innerHTML = ''; } };
}

// Horizontal bar used inside tables and lists: value / max as a filled track.
export function barHtml(value, max, color = 'var(--accent)', label = '') {
  const w = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return `<span class="hbar" role="img" aria-label="${esc(label)}"><span style="width:${w.toFixed(1)}%;--c:${color}"></span></span>`;
}

