#!/usr/bin/env python3
"""
Recolector del reto de soloQ.

Lee config.json, consulta la API de Riot y escribe docs/data/state.json,
que es lo que pinta la web. Solo usa la biblioteca estandar de Python.

It also stores every challenge match in full under docs/data/matches/<id>.json and
docs/data/timelines/<id>.json (package scripts/soloq), a quota per run, and then recomputes
docs/data/derived/<id>.json and docs/data/stats.json from the stored files (scripts/soloq/derive.py).

    RIOT_API_KEY=RGAPI-xxxx python scripts/update.py

En GitHub Actions la clave llega desde el secreto RIOT_API_KEY.
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from soloq import clips as clip_form, derive, ingest, live as live_games, live_analysis, lobby, store  # noqa: E402
from soloq.riot import (MIN_INTERVAL, SERVERS, USER_AGENT, KeyProblem, RiotClient,  # noqa: E402,F401
                        log)

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "config.json"
DATA_DIR = ROOT / "docs" / "data"
STATE_PATH = DATA_DIR / "state.json"

SOLO_QUEUE = 420
MAX_NEW_MATCHES = 160    # partidas nuevas por ejecucion (~3,5 min como mucho); si hay mas, entran en la siguiente
# Full match + timeline files written per run (2 requests each, 1 if the match is already cached);
# the rest, including old-schema files, go in the next runs.
MAX_DETAIL_MATCHES = 20
# Dias antes de la fecha limite en los que un jugador que pasa a "sin clasificar" se toma como
# reinicio de temporada (y no como un fallo puntual de la API).
RESET_WINDOW = timedelta(days=3)
DDRAGON_VERSIONS = "https://ddragon.leagueoflegends.com/api/versions.json"
# Adaptive cadence: the workflow runs the next pass in 2-3 min ("fast") while someone is in a soloQ
# game or a soloQ game that just ended is not in match-v5 yet, and in 20 min ("slow") otherwise.
# A finished game is awaited at most this long (match-v5 usually has it within a few minutes).
AWAIT_MAX = timedelta(minutes=30)
# Riot requests of one pass, all included (~30 today: 4 per player + spectator). The live game analysis
# only spends what is left under this cap, and at most ANALYSIS_MAX: with a pass every ~2.5 min and
# ~110 s between the last request of a pass and the first of the next (measured on Pablo's runs,
# 09/12), a 2-minute window holds about one pass, so this keeps the key (100 every 2 min) at half.
PASS_CAP = 50
ANALYSIS_MAX = 22
# Ranks of the players of the last 5 games of each one (soloq/lobby.py, "Elo estimado"): requests per
# pass when nobody is playing (a pass every 20 min); while someone plays, what PASS_CAP leaves.
LOBBY_SLOW = 90
LOBBY_FAST_MIN = 2 * lobby.COST  # always at least two games, or a busy evening would never fill any

TIERS = ["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND",
         "MASTER", "GRANDMASTER", "CHALLENGER"]
TIERS_ES = {"HIERRO": "IRON", "BRONCE": "BRONZE", "PLATA": "SILVER", "ORO": "GOLD",
            "PLATINO": "PLATINUM", "ESMERALDA": "EMERALD", "DIAMANTE": "DIAMOND",
            "MAESTRO": "MASTER", "GRANMAESTRO": "GRANDMASTER", "ASPIRANTE": "CHALLENGER"}
DIVISIONS = ["IV", "III", "II", "I"]

# El cliente de LoL copia los Riot ID con marcas invisibles de direccion de texto (U+2066...).
INVISIBLE = dict.fromkeys(map(ord, "​‌‍‎‏‪‫‬‭‮"
                                   "⁦⁧⁨⁩﻿"))


def clean_text(value) -> str:
    return str(value or "").translate(INVISIBLE).strip()


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_time(value: str) -> datetime:
    dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError(f"La fecha {value!r} necesita zona horaria, p. ej. 2026-12-08T00:00:00+01:00")
    return dt.astimezone(timezone.utc)


def parse_rank(text):
    """'ORO IV 20', 'Gold 4 20 LP' o 'Master 150' -> {'tier', 'division', 'lp'}."""
    if not text:
        return None
    tokens = str(text).upper().replace("LP", " ").split()
    if len(tokens) > 1 and tokens[0] == "GRAN":
        tokens = ["GRANMAESTRO"] + tokens[2:]
    if not tokens:
        return None
    tier = TIERS_ES.get(tokens[0], tokens[0])
    if tier not in TIERS:
        raise ValueError(f"Rango inicial no reconocido: {text!r}")
    rest = tokens[1:]
    division = "I"
    if TIERS.index(tier) < 7:
        if not rest:
            raise ValueError(f"Falta la division en el rango inicial {text!r}")
        d = rest.pop(0)
        d = {"1": "I", "2": "II", "3": "III", "4": "IV"}.get(d, d)
        if d not in DIVISIONS:
            raise ValueError(f"Division no reconocida en {text!r}")
        division = d
    lp = int(rest[0]) if rest else 0
    return {"tier": tier, "division": division, "lp": lp}


def ddragon_version(fallback):
    try:
        req = urllib.request.Request(DDRAGON_VERSIONS, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.load(resp)[0]
    except Exception as e:  # noqa: BLE001 - un fallo aqui no debe parar la actualizacion
        log(f"Aviso: no pude leer la version de Data Dragon ({e})")
        return fallback


def summarize_match(match: dict, puuid: str):
    info = match.get("info") or {}
    part = next((p for p in info.get("participants", []) if p.get("puuid") == puuid), None)
    if not part:
        return None
    duration = int(info.get("gameDuration") or 0)
    if duration > 100_000:  # partidas antiguas venian en milisegundos
        duration //= 1000
    end = info.get("gameEndTimestamp") or (info.get("gameStartTimestamp", 0) + duration * 1000)
    return {
        "id": match["metadata"]["matchId"],
        "end": int(end),
        "duration": duration,
        "champion": part.get("championName", ""),
        "position": part.get("teamPosition") or part.get("individualPosition") or "",
        "win": bool(part.get("win")),
        "remake": bool(part.get("gameEndedInEarlySurrender")),
        "kills": part.get("kills", 0),
        "deaths": part.get("deaths", 0),
        "assists": part.get("assists", 0),
        "cs": part.get("totalMinionsKilled", 0) + part.get("neutralMinionsKilled", 0),
        "vision": part.get("visionScore", 0),
        "damage": part.get("totalDamageDealtToChampions", 0),
        "gold": part.get("goldEarned", 0),
        "multikill": part.get("largestMultiKill", 0),
        "pentas": part.get("pentaKills", 0),
        "team": part.get("teamId", 0),
    }


def list_match_ids(client: RiotClient, route: str, puuid: str, start: datetime, until: datetime):
    ids, begin = [], 0
    while True:
        params = urllib.parse.urlencode({
            "startTime": int(start.timestamp()), "endTime": int(until.timestamp()),
            "queue": SOLO_QUEUE, "type": "ranked", "start": begin, "count": 100,
        })
        page = client.get(f"https://{route}.api.riotgames.com/lol/match/v5/matches/by-puuid/{puuid}/ids?{params}") or []
        ids.extend(page)
        if len(page) < 100 or begin >= 900:
            return ids
        begin += 100


def update_player(client, routes, entry, start, end, now, budget, cache, puuids=None):
    platform, account_route, match_route = routes
    game_name, _, tag = entry["riotId"].partition("#")
    if not game_name or not tag:
        entry["error"] = "El Riot ID debe tener la forma Nombre#TAG"
        return
    q = urllib.parse.quote
    account = client.get(
        f"https://{account_route}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/{q(game_name)}/{q(tag)}")
    if not account:
        entry["error"] = f"No existe el Riot ID {entry['riotId']}: revisa el nombre y el #TAG en config.json"
        return
    # El PUUID depende de la API key, asi que se resuelve en cada ejecucion y no se guarda.
    puuid = account["puuid"]
    if puuids is not None:
        puuids[puuid] = entry["key"]
    entry["riotId"] = f"{account.get('gameName', game_name)}#{account.get('tagLine', tag)}"

    summoner = client.get(f"https://{platform}.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/{puuid}")
    if summoner:
        entry["profileIconId"] = summoner.get("profileIconId")
        entry["level"] = summoner.get("summonerLevel")

    # Pasada la fecha limite, o si la temporada ya se ha reiniciado, el rango queda congelado:
    # es la clasificacion final.
    if now < end and not entry.get("frozenAt"):
        leagues = client.get(f"https://{platform}.api.riotgames.com/lol/league/v4/entries/by-puuid/{puuid}") or []
        solo = next((x for x in leagues if x.get("queueType") == "RANKED_SOLO_5x5"), None)
        rank = None
        if solo:
            rank = {
                "tier": solo["tier"], "division": solo["rank"], "lp": solo["leaguePoints"],
                "wins": solo["wins"], "losses": solo["losses"], "hotStreak": bool(solo.get("hotStreak")),
            }
        last = entry["history"][-1] if entry["history"] else None
        # Dentro de una temporada las victorias + derrotas nunca bajan y nadie vuelve a "sin clasificar":
        # si pasa, Riot ha empezado la temporada nueva y nos quedamos con el ultimo rango leido.
        reset = bool(last) and (
            (rank is None and now >= end - RESET_WINDOW)
            or (rank is not None and rank["wins"] + rank["losses"] < last["wins"] + last["losses"]))
        if reset:
            entry["frozenAt"] = iso(now)
            log("   la temporada se ha reiniciado: rango congelado con la ultima lectura")
        elif rank is None and entry["rank"]:
            log("   Riot no devuelve rango (fallo puntual?): se mantiene el anterior")
        else:
            if rank:
                snap = {k: rank[k] for k in ("tier", "division", "lp", "wins", "losses")}
                if not last or any(last.get(k) != v for k, v in snap.items()):
                    entry["history"].append({"t": iso(now), **snap})
            elif not entry["history"] and not entry.get("unrankedAt"):
                # Sin rango al empezar: su inicio sera el rango con el que se clasifique.
                entry["unrankedAt"] = iso(now)
            entry["rank"] = rank

    # Las partidas de la temporada nueva ya no cuentan.
    limit = min(end, parse_time(entry["frozenAt"])) if entry.get("frozenAt") else end

    if now >= start:
        ids = list_match_ids(client, match_route, puuid, start, min(now, limit))
        known = {m["id"] for m in entry["matches"]}
        new = [i for i in ids if i not in known]  # la API las da de mas nueva a mas antigua
        for match_id in new[:budget]:
            match = cache.get(match_id)
            if match is None:
                match = client.get(f"https://{match_route}.api.riotgames.com/lol/match/v5/matches/{match_id}")
                if match is None:
                    continue
                cache[match_id] = match
            summary = summarize_match(match, puuid)
            if summary:
                entry["matches"].append(summary)
        if len(new) > budget:
            log(f"   quedan {len(new) - budget} partidas por descargar; entran en la siguiente ejecucion")

    start_ms, end_ms = start.timestamp() * 1000, limit.timestamp() * 1000
    entry["matches"] = sorted(
        (m for m in entry["matches"] if start_ms <= m["end"] <= end_ms),
        key=lambda m: m["end"], reverse=True)


def next_cadence(previous: dict, players: list, live: list, now: datetime, active: bool):
    """Returns ("fast" | "slow", awaiting) for the next pass.

    awaiting: [{key, since, games}] for each player whose soloQ game ended (in a game at the
    previous pass, not now) and whose new match is not stored yet: `games` is how many matches
    they had when it ended; it is dropped once they have more, or after AWAIT_MAX."""
    if not active:
        return "slow", []
    solo = lambda entries: {e.get("key") for e in entries or [] if e.get("soloQ") and e.get("key")}
    playing, before = solo(live), solo(previous.get("live"))
    games = {p["key"]: len(p.get("matches") or []) for p in players}
    waiting = {a["key"]: a for a in (previous.get("meta") or {}).get("awaiting") or []
               if isinstance(a, dict) and a.get("key") in games}
    for key in before - playing:
        if key in games and key not in waiting:
            prev_games = next((len(p.get("matches") or []) for p in previous.get("players") or []
                               if p.get("key") == key), games[key])
            waiting[key] = {"key": key, "since": iso(now), "games": prev_games}
    awaiting = []
    for key, a in sorted(waiting.items()):
        try:
            since = parse_time(a["since"])
        except (KeyError, TypeError, ValueError):
            continue
        if games[key] > int(a.get("games") or 0) or now - since > AWAIT_MAX:
            continue
        awaiting.append({"key": key, "since": a["since"], "games": int(a.get("games") or 0)})
    return ("fast" if playing or awaiting else "slow"), awaiting


def load_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def build_players(config: dict, previous: dict) -> list:
    prev_players = {p.get("key"): p for p in previous.get("players", [])}
    players = []
    for cp in config.get("players", []):
        riot_id = clean_text(cp.get("riotId"))
        key = riot_id.lower()
        prev = prev_players.get(key, {})
        players.append({
            "key": key,
            "name": clean_text(cp.get("name")) or riot_id.split("#")[0],
            "riotId": prev.get("riotId") or riot_id,
            "profileIconId": prev.get("profileIconId"),
            "level": prev.get("level"),
            "rank": prev.get("rank"),
            "startRank": parse_rank(cp.get("startRank")),
            "history": list(prev.get("history", [])),
            "frozenAt": prev.get("frozenAt"),
            "unrankedAt": prev.get("unrankedAt"),
            "matches": list(prev.get("matches", [])),
            "error": None,
        })
    return players


def challenge_match_ids(players: list) -> list:
    """Every match of the challenge players (already soloQ and in dates), newest first, no repeats."""
    ends = {}
    for entry in players:
        for m in entry["matches"]:
            ends[m["id"]] = max(ends.get(m["id"], 0), m.get("end") or 0)
    return sorted(ends, key=lambda i: (ends[i], i), reverse=True)


def match_files_summary(data_dir: Path, match_ids: list) -> dict:
    stored = sum(1 for mid in match_ids if not any(store.pending(data_dir, mid)))
    return {"matchSchema": store.MATCH_SCHEMA, "timelineSchema": store.TIMELINE_SCHEMA,
            "stored": stored, "pending": len(match_ids) - stored}


def run(config: dict, previous: dict, api_key: str, now: datetime, data_dir: Path,
        client=None, ddragon=None) -> tuple[dict, bool]:
    """One collector pass: returns the new state and whether anything changed (state or match files)."""
    server = str(config.get("server", "EUW")).upper()
    routes = SERVERS[server]
    start, end = parse_time(config["start"]), parse_time(config["end"])
    players = build_players(config, previous)

    status, message, calls, files = "ok", "", 0, 0
    live: list = []
    analysis = None
    if not api_key:
        status, message = "no_key", "Falta la API key de Riot (secreto RIOT_API_KEY)."
        log(message)
    else:
        client = client or RiotClient(api_key)
        cache: dict = {}
        puuids: dict = {}  # PUUID -> player key, this run only (never stored)
        budget = max(10, MAX_NEW_MATCHES // max(1, len(players)))
        try:
            for entry in players:
                log(f"-> {entry['name']} ({entry['riotId']})")
                try:
                    update_player(client, routes, entry, start, end, now, budget, cache, puuids)
                except KeyProblem:
                    raise
                except Exception as e:  # noqa: BLE001 - un jugador con problemas no tumba al resto
                    entry["error"] = f"Error consultando a Riot: {e}"
                if entry["error"]:
                    log(f"   ERROR: {entry['error']}")
                else:
                    r = entry["rank"]
                    rank_txt = f"{r['tier']} {r['division']} {r['lp']} LP" if r else "sin clasificar"
                    log(f"   {rank_txt} | {len(entry['matches'])} partidas en el reto")
            try:
                result = ingest.ingest(client, routes[2], data_dir, challenge_match_ids(players), puuids,
                                       {p["key"] for p in players}, cache, MAX_DETAIL_MATCHES)
                files = result["files"]
                log(f"Match files: {result['written']} written, {result['failed']} failed, "
                    f"{result['pending']} pending")
            except KeyProblem:
                raise
            except Exception as e:  # noqa: BLE001 - match files must not stop the state update
                log(f"Match files: error ({e})")
            if live_games.enabled() and start <= now < end:
                live, games, live_errors = live_games.fetch_games(client, routes[0], puuids, now)
                log(f"Live: {len(live)} player(s) in a game")
                if live_analysis.enabled():
                    budget = max(0, min(ANALYSIS_MAX, PASS_CAP - client.calls))
                    try:
                        result = live_analysis.run(
                            client, routes, data_dir, games, puuids, players, now, budget, cache=cache,
                            keep_on_error=live_errors > 0,
                            ddragon_version=(previous.get("meta") or {}).get("ddragonVersion"))
                        files += result["files"]
                        analysis = {k: result[k] for k in ("games", "calls", "pending")}
                        log(f"Live analysis: {result['games']} game(s), {result['calls']} request(s) of {budget}, "
                            f"{result['pending']} still pending" + (f", stopped by {result['stoppedBy']}"
                                                                    if result["stoppedBy"] else ""))
                    except Exception as e:  # noqa: BLE001 - the analysis must not stop the state update
                        log(f"Live analysis: error ({e})")
            try:
                # while someone plays, what is left under PASS_CAP (passes every ~2.5 min), at least two
                # games: requests are spaced 1.25 s apart, so a pass never goes over the key limit anyway
                lobby_calls = max(LOBBY_FAST_MIN, PASS_CAP - client.calls) if live else LOBBY_SLOW
                result = lobby.update(client, routes[0], routes[2], data_dir, lobby.recent_ids(players), cache,
                                      lobby_calls, iso(now), puuids, {p["key"] for p in players})
                files += 1 if result["done"] else 0
                log(f"Lobby ranks: {result['done']} game(s), {result['failed']} failed, {result['pending']} pending")
            except KeyProblem:
                raise
            except Exception as e:  # noqa: BLE001 - the ranks must not stop the state update
                log(f"Lobby ranks: error ({e})")
        except KeyProblem as e:
            status = "key_error"
            message = "La API key de Riot no es valida o ha caducado. Renueva el secreto RIOT_API_KEY."
            log(f"{message} ({e})")
        calls = client.calls
        if status == "ok" and any(p["error"] for p in players):
            status, message = "partial", "Algunos jugadores no se pudieron actualizar."

    # Live game files of games that are over (or with nobody live this pass) go away: third-party data
    # never outlives the game. live_analysis.run already did it when it ran.
    if analysis is None:
        keep = {e.get("gameId") for e in live if e.get("gameId")} if live_analysis.enabled() else set()
        files += live_analysis.cleanup(data_dir, keep, now)

    # Average rank of allies and rivals in every game summary (from lobby.json; never calls Riot).
    try:
        lobby.annotate(players, lobby.load(data_dir))
    except Exception as e:  # noqa: BLE001
        log(f"Lobby annotate: error ({e})")

    # Derived files and stats.json, from the stored files only (also without a key: they never call Riot).
    try:
        derived = derive.run(data_dir, {"players": players, "challenge": {"start": iso(start), "end": iso(end)}})
        files += derived["files"]
        log(f"Derived: {derived['matches']} matches, {derived['files']} file(s) written, "
            f"{derived['failed']} failed, stats.json {derived['statsBytes'] // 1024} KB")
    except Exception as e:  # noqa: BLE001 - stats must not stop the state update
        log(f"Derived: error ({e})")

    # Clips from the Google Form (config.json -> clipsCsv); never calls Riot.
    clip_count = (previous.get("meta") or {}).get("clips")
    try:
        result = clip_form.run(config, players, data_dir)
        files += result["files"]
        clip_count = result["clips"]
        for w in result["warnings"]:
            log(w)
        if clip_count is not None:
            log(f"Clips: {clip_count}")
    except Exception as e:  # noqa: BLE001 - the form must not stop the state update
        log(f"Clips: error ({e})")

    prev_meta = previous.get("meta", {})
    cadence, awaiting = next_cadence(previous, players, live, now, status in ("ok", "partial") and start <= now < end)
    log(f"Next pass: {cadence}" + (f" (waiting for {', '.join(a['key'] for a in awaiting)})" if awaiting else ""))
    state = {
        "meta": {
            "status": status,
            "message": message,
            "ddragonVersion": (ddragon or ddragon_version)(prev_meta.get("ddragonVersion")),
            "demo": False,
            "matchFiles": match_files_summary(data_dir, challenge_match_ids(players)),
            "clips": clip_count,
            "cadence": cadence,
            "awaiting": awaiting,
            "liveAnalysis": analysis,
        },
        "challenge": {
            "name": config.get("name") or "SoloQ Challenge",
            "server": server,
            "start": iso(start),
            "end": iso(end),
            "clipsForm": str(config.get("clipsForm") or "") or None,
        },
        "players": players,
        "live": live,
    }
    digest = hashlib.sha256(json.dumps(state, sort_keys=True).encode("utf-8")).hexdigest()
    changed = digest != prev_meta.get("digest") or files > 0
    state["meta"]["digest"] = digest
    state["meta"]["updatedAt"] = iso(now) if changed or not prev_meta.get("updatedAt") else prev_meta["updatedAt"]
    state["meta"]["checkedAt"] = iso(now)
    log(f"Estado: {status} | peticiones a Riot: {calls} | cambios: {'si' if changed else 'no'}")
    return state, changed


def main() -> int:
    config = load_json(CONFIG_PATH, None)
    if config is None:
        log("No encuentro config.json")
        return 1
    server = str(config.get("server", "EUW")).upper()
    if server not in SERVERS:
        log(f"Servidor desconocido: {server}. Usa uno de: {', '.join(SERVERS)}")
        return 1
    previous = load_json(STATE_PATH, {})
    api_key = os.environ.get("RIOT_API_KEY", "").strip()
    state, changed = run(config, previous, api_key, datetime.now(timezone.utc), DATA_DIR)

    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as fh:
            fh.write(f"changed={'true' if changed else 'false'}\nstatus={state['meta']['status']}\n"
                     f"cadence={state['meta']['cadence']}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
