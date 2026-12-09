// Score help page (#/nota): how the 0-10 game score, MVP and ACE are computed, in plain Spanish.
// Text from knowledge/score.md; weights must match scripts/soloq/score.py (SCORE_VERSION 1).
import { esc } from './shared.js';

export const WEIGHTS = {
  // kda, kp, damage, tank, gold, cs, lane, objectives, vision, utility (percent, each row sums 100)
  Top: [15, 10, 15, 10, 10, 10, 15, 10, 5, 0],
  Jungla: [15, 20, 10, 5, 10, 5, 5, 20, 10, 0],
  Mid: [15, 15, 20, 0, 10, 10, 15, 5, 5, 5],
  ADC: [15, 10, 25, 0, 10, 15, 15, 5, 5, 0],
  Support: [20, 15, 10, 5, 0, 0, 10, 10, 15, 15],
};
const METRICS = [
  ['KDA', '(kills + asistencias) / muertes'],
  ['Participación', 'kills de tu equipo en las que estás (matas o asistes)'],
  ['Daño', 'daño a campeones'],
  ['Aguante', 'daño recibido más daño mitigado: aguantar en primera línea'],
  ['Oro', 'oro ganado'],
  ['Farmeo', 'súbditos y monstruos (CS)'],
  ['Línea', 'ventaja de oro sobre tu rival de línea al minuto 15 (al 10 si la partida no llega)'],
  ['Objetivos', 'dragones, barones, heraldos, larvas y Atakhan en los que participas, torres y daño a torres'],
  ['Visión', 'puntuación de visión'],
  ['Ayuda', 'curas y escudos a aliados, y tiempo de control a los rivales'],
];
const WHY = [
  ['Top', 'Isla de la grieta: ganar la línea, aguantar y presionar torres pesan tanto como el daño.'],
  ['Jungla', 'Su trabajo es estar en las peleas y en los objetivos; su «línea» contra el otro jungla cuenta poco.'],
  ['Mid', 'Daño y ganar la línea; algo de control y ayuda, porque muchos magos de mid controlan.'],
  ['ADC', 'Es quien más daño tiene que meter y vive del farmeo; casi nada de visión.'],
  ['Support', 'No se le pide oro ni farmeo: cuenta sobrevivir, que sus kills sean del equipo, la visión y ayudar. Visión y ayuda no pesan más porque el support casi siempre es el primero de los diez en visión, y con más peso todos los supports sacaban más nota que el resto solo por serlo.'],
];

// On a wide screen each row says what it measures in a last column (the list under the table is
// then hidden); on a narrow one that column goes and the list stays.
function weightsTable() {
  const roles = Object.keys(WEIGHTS);
  const max = Math.max(...roles.flatMap(r => WEIGHTS[r]));
  return `<div class="table-scroll"><table class="board nota-table">
    <thead><tr><th>Cuenta</th>${roles.map(r => `<th class="r">${esc(r)}</th>`).join('')}<th class="nota-what">Qué mide</th></tr></thead>
    <tbody>${METRICS.map(([name, what], i) => `<tr><th scope="row" title="${esc(what)}">${esc(name)}</th>${roles.map(r => {
      const w = WEIGHTS[r][i];
      return `<td class="r">${w ? `<span class="w-cell" style="--w:${(w / max).toFixed(2)}">${w}%</span>` : '<span class="muted">–</span>'}</td>`;
    }).join('')}<td class="nota-what">${esc(what)}</td></tr>`).join('')}</tbody>
  </table></div>`;
}

function html() {
  return `<section class="block nota" aria-labelledby="nota-h">
    <div class="block-head"><h2 id="nota-h">Cómo se calcula la nota</h2>
      <p class="hint">La nota de partida va de 0 a 10. Es nuestra, no la de ninguna otra web, y la misma partida siempre da la misma nota.</p></div>
    <ol class="rules nota-steps">
      <li class="rule"><span class="rule-n">1</span><div><h3>Te comparamos con los otros nueve</h3>
        <p>Estadística por estadística, cuenta a cuántos de los otros nueve jugadores de la partida superas (un empate vale medio). Si eres el mejor de los diez, 100 %; si eres el peor, 0 %; en medio, 50 %.</p></div></li>
      <li class="rule"><span class="rule-n">2</span><div><h3>Cada rol mira lo que le importa</h3>
        <p>Esos porcentajes se mezclan con los pesos de tu rol (tabla de abajo): al ADC le cuenta mucho el daño y el farmeo; al support, la visión y ayudar a los demás.</p></div></li>
      <li class="rule"><span class="rule-n">3</span><div><h3>Ganar cuenta, pero no lo es todo</h3>
        <p>El 85 % de la nota es cómo jugaste y el 15 % si ganaste: una victoria suma 1,5 puntos. Así una gran partida perdida puede tener más nota que ir de pasajero en una ganada.</p></div></li>
    </ol>
    <p class="nota-formula"><code>nota = 10 × (0,85 × rendimiento + 0,15 × ganaste)</code></p>
    <p class="hint">Redondeada a un decimal. Si todos empatan en todo, quien gana saca 5,8 y quien pierde 4,3; ser el mejor de los diez en todo y ganar da un 10.</p>
  </section>

  <section class="block" aria-labelledby="mvp-h">
    <div class="block-head"><h2 id="mvp-h">MVP y ACE</h2></div>
    <dl class="nota-badges">
      <div><dt><span class="badge mvp">MVP</span></dt><dd>La nota más alta del equipo que gana.</dd></div>
      <div><dt><span class="badge ace">ACE</span></dt><dd>La nota más alta del equipo que pierde.</dd></div>
    </dl>
    <p class="hint">Si hay empate, se lo lleva el de menor número de jugador en la partida. Los remakes (menos de 5 minutos o rendición temprana) no tienen nota, ni MVP ni ACE, y no cuentan en las estadísticas.</p>
  </section>

  <section class="block" aria-labelledby="pesos-h">
    <div class="block-head"><h2 id="pesos-h">Lo que cuenta en cada rol</h2>
      <p class="hint">Peso de cada estadística en la parte de rendimiento. Cada columna suma 100 %; sin rol conocido, todas pesan lo mismo.</p></div>
    ${weightsTable()}
    <dl class="nota-metrics">${METRICS.map(([n, w]) => `<div><dt>${esc(n)}</dt><dd>${esc(w)}</dd></div>`).join('')}</dl>
    <p class="hint note">Si falta un dato en una partida (por ejemplo, la diferencia con tu rival de línea cuando no hay línea de tiempo), esa estadística no cuenta y las demás se reparten su peso.</p>
  </section>

  <section class="block" aria-labelledby="porque-h">
    <div class="block-head"><h2 id="porque-h">Por qué estos pesos</h2></div>
    <dl class="nota-why">${WHY.map(([r, t]) => `<div><dt>${esc(r)}</dt><dd>${esc(t)}</dd></div>`).join('')}</dl>
    <p class="hint note">Con las 64 partidas jugadas hasta el 8 de diciembre la nota media fue 5,4: 6,9 quien gana y 4,0 quien pierde; por rol, entre 5,2 y 5,7.</p>
  </section>`;
}

export const scoreHelpPage = {
  title: 'Cómo se calcula la nota',
  mount(root) { root.innerHTML = html(); },
  update() {},
};
