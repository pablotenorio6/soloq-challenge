// Rules page (#/normas), read from data/rules.json.
import { esc, loadJson, loadingHtml } from './shared.js';
import { keepUi } from './keep.js';

const fmtMadrid = new Intl.DateTimeFormat('es-ES', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid',
});

function when(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? fmtMadrid.format(t) : '—';
}

function render(root, r) {
  const rules = (r.rules || []).map((x, i) => `<li class="rule">
      <span class="rule-n" aria-hidden="true">${i + 1}</span>
      <div><h3>${esc(x.title)}</h3><p>${esc(x.text)}</p></div>
    </li>`).join('');
  const pun = r.punishment || {};
  root.innerHTML = `<section class="block" aria-labelledby="rules-h">
      <div class="block-head">
        <h2 id="rules-h">${esc(r.title || 'Normas')}</h2>
        ${r.intro ? `<p class="hint">${esc(r.intro)}</p>` : ''}
      </div>
      <dl class="rules-dates">
        <div><dt>Empieza</dt><dd>${esc(when(r.start))}</dd></div>
        <div><dt>Acaba</dt><dd>${esc(when(r.end))}</dd></div>
      </dl>
      <p class="hint note">Horas de España.</p>
      <ol class="rules">${rules}</ol>
    </section>
    <section class="block" aria-labelledby="punish-h">
      <div class="block-head"><h2 id="punish-h">${esc(pun.title || 'Castigo al último')}</h2></div>
      <div class="punish"><span class="last-tag">Último</span><p>${esc(pun.text || 'Por decidir.')}</p></div>
    </section>`;
}

let shown = null; // the rules on screen

export const rulesPage = {
  title: 'Normas',
  mount(root) {
    shown = null;
    root.innerHTML = `<section class="block">${loadingHtml('Cargando normas…', 3)}</section>`;
    this.update(root);
  },
  // rules.json is edited by hand: repainted only when it changes
  update(root) {
    loadJson('rules')
      .then(r => {
        if (root.dataset.route !== 'normas' || r === shown) return;
        shown = r;
        keepUi(root, () => render(root, r));
      })
      .catch(e => {
        if (root.dataset.route !== 'normas') return;
        root.innerHTML = `<section class="block"><p class="empty">No se pudo leer data/rules.json (${esc(e.message)}).</p></section>`;
      });
  },
};
