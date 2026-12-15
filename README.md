# SoloQ Challenge

Web para seguir nuestro reto de soloQ en League of Legends: clasificación, LP subidos desde el inicio, evolución del rango, premios, últimas partidas y una ficha por jugador. Gana quien esté más alto cuando acabe el reto.

Los datos salen de la API de Riot con una GitHub Action (cada 20 minutos, y cada 2-3 mientras alguien juega soloQ), y la web se publica gratis en GitHub Pages. No hace falta tener ningún PC encendido.

**Web:** https://pablotenorio6.github.io/soloq-challenge/ · **Demo con datos inventados:** https://pablotenorio6.github.io/soloq-challenge/?demo

```
config.json             quién juega y las fechas del reto
scripts/update.py       consulta la API de Riot y escribe docs/data/state.json
scripts/demo_data.py    genera docs/data/demo.json (datos inventados para la demo)
docs/                   la web (HTML, CSS y JS sin dependencias)
.github/workflows/      la Action que actualiza y publica (cada 20 min, o cada 2-3 si alguien juega)
```

Y lo que se añadió después (web v2):

```
scripts/soloq/          recolector v2: cliente de Riot, descarga de partidas, cálculos, nota y «jugando ahora»
scripts/derive.py       rehace a mano los cálculos (derived/ y stats.json) sin pedir nada a Riot
scripts/import_picks.py importa las apuestas del pickem a docs/data/picks.json
scripts/check.py        tests y comprobación del JS
docs/js/                las páginas de la web (módulos JS, sin dependencias)
tests/                  tests del recolector, los cálculos y el pickem
```

## Páginas de la web

| Dirección | Qué hay |
|---|---|
| `#/` | Portada: la escalada, que es también la clasificación (por jugador: puesto, carril del rango de salida al actual, rango y LP, MMR, partidas, winrate, KDA, racha, última partida y si está jugando ahora; la fila entera abre la ficha), «El parte» (titulares de las últimas 24 horas sacados de los datos: rachas, tilt, LP del día, subidas de división, peleas por un puesto, partidón y desastre, multikills, cara a cara, clips nuevos, el que más «?» echa y el que más pings hace, quién lleva días sin jugar y el cierre del pickem; cada uno enlaza a su partida o jugador), las etiquetas de cada uno (cada una abre su clasificación en Comparar), evolución, premios y cara a cara. |
| `#/partidas` | Quién está jugando ahora e historial de todas las partidas del reto agrupado por días: filtros por jugador, campeón, rol y resultado, rango de fechas (Hoy, Ayer, 3 y 7 días o desde/hasta) y orden (nota, kills, muertes, KDA, daño, oro al 15, pings, «?», duración), todo en el enlace; cada fila enseña objetos, rival de línea, KP, daño, oro, oro al 15, visión, multikills y pings sin abrir la partida; «Ver las N» para verlas todas. Debajo, partidas por día. |
| `#/directo/<gameId>` | Partida en directo de alguien del reto (se entra desde «En directo» en la portada, «Jugando ahora» o el historial): los diez jugadores con el aspecto que llevan, hechizos, runa clave y ramas, baneos, rango y victorias de la temporada, maestría con su campeón (nivel, puntos, notas recientes, cuándo lo jugó), sus últimas 10 partidas de soloQ y etiquetas («Main», «OTP», «Primera vez», «En racha», «¿Smurf?», «Fuera de su rol», «Dúo con…», «Ya jugó con…»); duelos por línea, equipo contra equipo (rango medio, forma, experiencia, composición física/mágica) y una probabilidad orientativa de ganar. Al acabar la partida se borra. |
| `#/partida/<id>` | Una partida: el duelo de línea de cada uno del reto (rival, oro al 10 y al 15, CS), resumen de los dos equipos con los premios de la partida entre los diez (más daño, oro, CS, visión, control, muertes, pings, «?»…), estadísticas (también los pings de cada tipo), gráficas y reproductor de la partida en el minimapa. |
| `#/jugador/<clave>` | Ficha de un jugador: todas sus partidas (forma y lista completa), sus etiquetas, su puesto en cada una de las etiquetas, su marcador contra cada uno de los otros (y cómo les va juntos y en contra), sus récords, todas sus estadísticas comparadas con el grupo (también los pings), por campeón y por rol, mapa de dónde mata y dónde muere, tendencias, nota de cada partida y sus clips. |
| `#/comparar` | Los seis frente a frente: más de 60 etiquetas sacadas de los números (hasta 5 por jugador, con su porqué; cada una se despliega con la clasificación de todos y `?etiqueta=<id>` abre una), cara a cara de dos jugadores con todas las partidas en que coincidieron (`?a=…&b=…`), dúos y rivales (cómo les va a cada pareja juntos y en contra: pareja de oro, maldita, enemigos íntimos, el verdugo), récords (la mejor partida de cada uno en cada estadística), pings (todos los tipos, por partida), medias por partida con fechas (`?tabla=7d`; cada cifra abre las partidas de ese jugador ordenadas por ella), una estadística partida a partida con fechas y ventana (`?stat=dpm&media=1&fechas=3d`; tocar la gráfica abre esas partidas), por rol, todos los campeones, a qué hora juega cada uno y rachas. |
| `#/clips` | Clips del grupo: vídeos de Medal, YouTube, Twitch, TikTok o Streamable que cada uno da de alta con el formulario de Google (`config.json` → `clipsForm`); la respuesta se lee de la hoja publicada como CSV (`clipsCsv`) en cada pasada. Filtro por jugador (`?jugador=…`); en la ficha, «Sus clips». Para quitar uno: borrar su fila en la hoja o escribir algo en una columna «Oculto». |
| `#/pickem` | Apuestas del reto: orden final, último, nueve categorías entre los seis, cuatro picantes (el desaparecido, donante oficial, el día negro, la partida de la vergüenza), la liga a la que llega el ganador, un comodín de doble o nada y una frase de beef dirigida a quien quieras (sale en el muro del beef). |
| `#/normas` | Normas del reto (salen de `docs/data/rules.json`). |
| `#/nota` | Cómo se calcula la nota de cada partida (0 a 10), el MVP y el ACE. |

Todo enlaza: cada nombre lleva a la ficha del jugador, cada partida a su página, cada campeón y cada rol al historial filtrado (y por el jugador si lo hay). El botón atrás del navegador vuelve a donde estabas.

## De dónde salen los datos

En cada pasada (cada 20 minutos, o cada 2-3 mientras alguien juega), `scripts/update.py`:

1. Lee el rango y las partidas de cada jugador, como siempre, y escribe `docs/data/state.json`.
2. Descarga cada partida del reto entera y su línea de tiempo (hasta 20 por pasada, para no pasarse del límite de Riot) en `docs/data/matches/<id>.json` y `docs/data/timelines/<id>.json`. No se guarda el PUUID. De cada jugador se guardan también sus pings por tipo (el «?», ayuda, retirada…; Riot no da el chat). Las partidas guardadas con un formato viejo (`schema`) se vuelven a bajar una vez, a 20 por pasada.
3. Calcula, solo con lo ya descargado, `docs/data/derived/<id>.json` (rival de línea, diferencias a los 10 y 15 minutos, nota, MVP y ACE…) y `docs/data/stats.json` (los totales por jugador, campeón y rol, mapas, tendencias y una fila por partida para el historial).
4. Mira quién está en partida en ese momento (`live` en `state.json`). `SOLOQ_LIVE=off` lo apaga.
5. Pregunta el rango de los 10 jugadores de las 5 últimas partidas de cada uno y lo guarda en `docs/data/lobby.json` (sin PUUID). Cada partida resumida en `state.json` lleva `gameElo`: la mediana de rango de la partida sin contar a los del reto. El «MMR» de la clasificación (estimado: Riot no da el MMR) es la media de esas 5. Las partidas nuevas se miran en la misma pasada que las encuentra, así que el rango es prácticamente el que tenían al jugarla.

Todo sale de la API de Riot y de Data Dragon (iconos y nombres). Si se cambia un cálculo, `python scripts/derive.py` lo rehace sin pedir nada a Riot.

## Pickem: recoger las apuestas

Cada uno rellena `#/pickem`, pulsa «Copiar apuesta» y manda el texto al grupo o por privado a un organizador. El organizador:

1. Hace `git pull` y pega los mensajes recibidos en un `.txt` fuera del repo (vale el chat entero).
2. Antes del cierre: `python scripts/import_picks.py C:/ruta/apuestas.txt --before-close`. Después del cierre, sin `--before-close`. Con `--dry-run` ve el resultado sin escribir nada.
3. Hace commit y push de `docs/data/picks.json` y `docs/data/pickem.json`. Se puede importar por tandas: cada importación se junta con lo que ya había (una apuesta por nombre, gana la última).

El cierre, los jugadores y las categorías están en `docs/data/pickem.json`. Las apuestas del primer formulario (con duelos, `PICKEM:v1`) se siguen importando: les cuentan el orden y el último. Las v2 mandadas antes de los picantes (sin la parte `x`) siguen valiendo y puntúan 0 en los picantes.

## Puesta en marcha

1. **Crea un repositorio público en GitHub** y sube esta carpeta. Tiene que ser público: GitHub Pages es gratis en repos públicos y ahí los minutos de Actions no tienen límite.

   ```powershell
   git init -b main
   git add .
   git commit -m "SoloQ Challenge"
   git remote add origin https://github.com/TU_USUARIO/TU_REPO.git
   git push -u origin main
   ```

2. **Consigue una API key de Riot** en [developer.riotgames.com](https://developer.riotgames.com) (entras con tu cuenta de Riot).
   - La *Development API Key* sale al momento pero **caduca cada 24 horas**. Sirve para probar.
   - Para todo el reto, pide una *Personal API Key*: **Register Product → Personal API Key**. Es gratis y Riot la revisa en unos días. Describe el proyecto tal cual: una web privada para seguir un reto de soloQ entre amigos.

3. **Guarda la clave como secreto del repo:** Settings → Secrets and variables → Actions → *New repository secret*. Nombre `RIOT_API_KEY`, valor la clave. La clave nunca se escribe en ningún archivo.

4. **Activa Pages:** Settings → Pages → Build and deployment → Source: **GitHub Actions**.

5. **Crea el entorno `espera`:** Settings → Environments → *New environment*, nombre `espera`, marca **Wait timer** y pon `20` minutos. Es el despertador de las actualizaciones (abajo se explica).

6. **Rellena `config.json`** con los jugadores y las fechas, haz commit y push. La web queda en `https://TU_USUARIO.github.io/TU_REPO/`.

7. **Arranca la cadena de actualizaciones:** pestaña **Actions → Actualizar reto → Run workflow**.

### Cómo se actualiza sola

La programación de GitHub (cron) se retrasa o se salta muchas veces, sobre todo en repos nuevos, así que no se depende de ella. Cada ejecución lanzada a mano o por el cron acaba con un job `next` que usa el entorno `espera`: GitHub lo deja esperando 20 minutos (sin gastar máquina) y después ese job vuelve a lanzar el workflow. Así se encadenan solas. Si hay dos cadenas a la vez, solo sigue la más nueva.

**Cadencia rápida**: si al acabar una pasada alguien está en una partida de soloQ, o acaba de terminar una que Riot aún no da en su historial (se espera hasta 30 min), `update.py` deja `cadence=fast` (también en `state.json` → `meta.cadence` y `meta.awaiting`) y en lugar de `next` corre `next-fast`: espera 90 s en la propia máquina de Actions (gratis en un repo público, sin entorno ni ajustes) y lanza la siguiente pasada. Una partida sale en la web unos 3-5 minutos después de acabar. Son ~30 peticiones a Riot por pasada: unas 20 cada 2 minutos, lejos del límite de 100 de la clave. La web abierta se pone al día sola: pregunta cada minuto si hay datos nuevos (y al volver a la pestaña o desbloquear el móvil) y, si ha cambiado el código publicado, se recarga cuando no molesta.

**Partida en directo**: con alguien del reto en una partida, `scripts/soloq/live_analysis.py` escribe `docs/data/live/<gameId>.json` con los diez jugadores. Lo de la partida (campeones, aspectos, hechizos, runa clave, baneos) viene gratis en la respuesta de espectador que ya se pedía; en partidas clasificatorias pide además, por jugador, su rango (1 petición), su maestría (1) y sus últimas 10 partidas de soloQ (1 + 10, las que ya están guardadas no se piden). Rango y maestría se leen una vez por partida y se guardan; la pasada nunca pasa de 50 peticiones en total (`PASS_CAP`) y el análisis gasta como mucho 22 (`ANALYSIS_MAX`), así que se completa en varias pasadas: rango y maestría en la primera, el historial en las siguientes. Al acabar la partida el archivo se borra. `SOLOQ_LIVE_ANALYSIS=off` lo apaga (y `SOLOQ_LIVE=off`, todo «Jugando ahora»).

Los push también actualizan la web, pero no abren cadena. Para forzar una actualización, o rearrancar la cadena si alguna vez se corta, usa **Actions → Actualizar reto → Run workflow**.

## config.json

```json
{
  "name": "SoloQ Challenge",
  "server": "EUW",
  "start": "2026-12-08T00:00:00+01:00",
  "end": "2027-01-31T23:59:59+01:00",
  "players": [
    { "name": "Yo", "riotId": "MiNick#EUW" },
    { "name": "Colega", "riotId": "SuNick#1234", "startRank": "Oro IV 20" }
  ]
}
```

| Campo | Qué es |
|---|---|
| `name` | Título de la web. |
| `server` | `EUW`, `EUNE`, `NA`, `LAN`, `LAS`, `BR`, `OCE`, `KR`, `JP`, `TR` o `RU`. |
| `start`, `end` | Inicio y fecha límite, con zona horaria (`+01:00` es la hora peninsular en invierno). |
| `players[].name` | Nombre que se ve en la web. |
| `players[].riotId` | Riot ID completo, con el `#TAG`. |
| `players[].startRank` | Opcional. Rango de salida para calcular los LP subidos, p. ej. `"Oro IV 20"`, `"Platino 2 55"` o `"Master 120"`. Si no se pone, se usa la primera lectura antes del inicio del reto. |

## Reglas que aplica la web

- Solo cuentan las partidas de **SoloQ** (cola 420) que acaban entre `start` y `end`. Los remakes se listan pero no cuentan para las estadísticas.
- La clasificación ordena por rango actual. Para comparar, cada división vale 100 puntos y cada liga 400 (Hierro IV 0 LP = 0; Master+ = 2800 + LP).
- **LP vs inicio:** es exacto si hay una lectura del rango anterior al inicio del reto o un `startRank` en `config.json`. Si no (por ejemplo, si el reto empezó antes de montar la web), se estima: Riot no da los LP de cada partida, así que se parte de la primera lectura y se deshacen las partidas jugadas antes con los LP medios que gana y pierde cada jugador. Esos LP medios se miden solos entre lecturas consecutivas (24/22 por defecto hasta tener datos). En la web, lo estimado lleva ≈ y en la gráfica sale con línea discontinua.
- Pasada la fecha límite, el rango se congela con la última lectura anterior. Como se lee cada 20 minutos, una partida que termine justo antes del final puede no entrar.
- Si Riot empieza la temporada nueva antes de `end`, el rango de cada jugador se congela solo con la última lectura de la temporada vieja y las partidas de la nueva no cuentan. Se detecta porque las victorias + derrotas bajan, o porque el jugador pasa a "sin clasificar" en los 3 últimos días.
- Los premios (más partidas, mejor winrate y KDA con un mínimo de 5 partidas, rachas, más kills o muertes en una partida, multikills…) se recalculan con cada partida.

## Si algo falla

- **La key caduca o es incorrecta:** la web muestra un aviso, los datos anteriores se conservan y la Action falla una vez (GitHub te avisa por correo). Cambia el secreto `RIOT_API_KEY` y lanza el workflow a mano.
- **Un Riot ID no existe:** sale un aviso con el nombre del jugador. Corrige `config.json`.
- **La web deja de actualizarse:** si la cadena se corta (por ejemplo, por una caída de GitHub), la última ejecución sale en rojo y GitHub te avisa por correo. Lánzala otra vez con **Run workflow**.

## Probar en local

Necesitas Python 3.10 o superior; no hay dependencias que instalar.

```powershell
$env:RIOT_API_KEY = "RGAPI-tu-clave"
python scripts/update.py
python -m http.server 8000 --directory docs
```

Abre http://localhost:8000. Con http://localhost:8000/?demo ves la web con datos inventados.

Para ver la web sin pedir nada a Riot basta con el servidor (`python -m http.server 8000 --directory docs`) y `?demo`: la demo trae sus propias partidas en `docs/data/demo/` (las genera `python scripts/demo_data.py`).

Antes de subir un cambio, los checks (tests y comprobación del JS; el JS necesita Node instalado):

```powershell
python scripts/check.py
```

---

Este proyecto no está respaldado por Riot Games ni refleja las opiniones de Riot Games o de nadie implicado oficialmente en la producción o gestión de League of Legends. League of Legends y Riot Games son marcas comerciales o registradas de Riot Games, Inc.
