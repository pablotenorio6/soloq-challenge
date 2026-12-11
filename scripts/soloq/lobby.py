"""Rank of the ten players of every challenge game: the base of the "Elo estimado".

Riot gives no MMR, and a match-v5 game carries no ranks. The closest thing is the rank of the other
nine players, asked to league-v4. That is their rank *now*, so only the last RECENT games of each
player are looked up, in the same run that finds them (at most ~20 minutes after they ended).

Stored in docs/data/lobby.json, without PUUIDs (they change with every API key):
    {"version": 1, "matches": {"EUW1_123": {"at": "2026-12-11T10:00:00Z", "end": 1765400000000,
                                            "players": [[100, 1250, null], [100, 1310, "teno#1"], ...]}}}
One row per participant: team, linear rank score of the web (Hierro IV 0 LP = 0, each division 100,
each tier 400, Master+ = 2800 + LP; null with no soloQ rank) and the challenge key for our players.

The "Elo" of a game is the median score of the players that are not in the challenge.
"""
from __future__ import annotations

import json
from pathlib import Path

from .ingest import player_key

LOBBY_FILE = "lobby.json"
VERSION = 2
TIERS = ["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND",
         "MASTER", "GRANDMASTER", "CHALLENGER"]
DIVISIONS = ["IV", "III", "II", "I"]
MASTER_FLOOR = 2800
RECENT = 5  # games per player that count for the "Elo estimado" (same as ELO_GAMES in shared.js)
MIN_RANKED = 3  # a game's median needs at least this many ranked players outside the challenge


def rank_score(entry):
    """Linear score of a league-v4 entry, or None."""
    if not isinstance(entry, dict) or entry.get("tier") not in TIERS:
        return None
    t = TIERS.index(entry["tier"])
    lp = int(entry.get("leaguePoints") or 0)
    if t >= 7:
        return MASTER_FLOOR + lp
    div = DIVISIONS.index(entry["rank"]) if entry.get("rank") in DIVISIONS else 0
    return t * 400 + div * 100 + lp


def load(data_dir: Path) -> dict:
    try:
        data = json.loads((data_dir / LOBBY_FILE).read_text(encoding="utf-8"))
        if data.get("version") == VERSION and isinstance(data.get("matches"), dict):
            return data
    except (FileNotFoundError, ValueError):
        pass
    return {"version": VERSION, "matches": {}}


def recent_ids(players: list, n: int = RECENT) -> list:
    """The last `n` games (no remakes) of every challenge player, newest first, no repeats."""
    ends = {}
    for entry in players:
        games = sorted((m for m in entry["matches"] if not m.get("remake")), key=lambda m: m.get("end") or 0)
        for m in games[-n:]:
            ends[m["id"]] = max(ends.get(m["id"], 0), m.get("end") or 0)
    return sorted(ends, key=lambda i: (ends[i], i), reverse=True)


def solo_score(client, platform: str, puuid: str, ranks: dict):
    """SoloQ score of a PUUID (cached for this run)."""
    if puuid not in ranks:
        leagues = client.get(f"https://{platform}.api.riotgames.com/lol/league/v4/entries/by-puuid/{puuid}") or []
        solo = next((x for x in leagues if isinstance(x, dict) and x.get("queueType") == "RANKED_SOLO_5x5"), None)
        ranks[puuid] = rank_score(solo)
    return ranks[puuid]


COST = 11  # requests per game at most: the match (if not cached this run) and ten ranks


def update(client, platform: str, match_route: str, data_dir: Path, match_ids: list, cache: dict,
           max_calls: int, now_iso: str, puuids: dict, keys: set) -> dict:
    """Look up the ranks of the games without them, newest first, spending at most `max_calls`
    requests. Returns counters."""
    data = load(data_dir)
    known = data["matches"]
    todo = [mid for mid in match_ids if mid not in known]
    done = failed = 0
    ranks: dict = {}
    first = client.calls
    for mid in todo:
        if client.calls - first + COST > max_calls:
            break
        raw = cache.get(mid) or client.get(f"https://{match_route}.api.riotgames.com/lol/match/v5/matches/{mid}")
        if raw is None:
            failed += 1
            continue
        cache[mid] = raw
        info = raw.get("info") or {}
        rows = []
        for part in info.get("participants") or []:
            if not isinstance(part, dict) or not part.get("puuid"):
                continue
            key = player_key(part, puuids, keys)
            # our own players' ranks are not needed: they never count in the median
            rows.append([part.get("teamId"), None if key else solo_score(client, platform, part["puuid"], ranks), key])
        known[mid] = {"at": now_iso, "end": info.get("gameEndTimestamp"), "players": rows}
        done += 1
    # games that are no longer anyone's last RECENT are dropped
    wanted = set(match_ids)
    for mid in [m for m in known if m not in wanted]:
        del known[mid]
    if done or len(known) != len(data["matches"]) or not (data_dir / LOBBY_FILE).exists():
        (data_dir / LOBBY_FILE).write_text(json.dumps(data, separators=(",", ":"), sort_keys=True) + "\n",
                                           encoding="utf-8")
    return {"done": done, "failed": failed, "pending": max(0, len(todo) - done - failed), "data": data}


def median(values):
    vals = sorted(values)
    n = len(vals)
    return None if not n else vals[n // 2] if n % 2 else round((vals[n // 2 - 1] + vals[n // 2]) / 2)


def game_elo(lob: dict):
    """Median score of the ranked players of a game outside the challenge, and how many there are."""
    vals = [row[1] for row in lob.get("players") or [] if row[2] is None and row[1] is not None]
    return (median(vals), len(vals)) if len(vals) >= MIN_RANKED else (None, len(vals))


def annotate(players: list, data: dict) -> None:
    """Write gameElo (median rank of the game without us) and gameRanked into every game summary."""
    games = data.get("matches", {})
    for entry in players:
        for m in entry["matches"]:
            m.pop("gameElo", None)
            m.pop("gameRanked", None)
            lob = games.get(m["id"])
            elo, n = game_elo(lob) if lob else (None, 0)
            if elo is not None:
                m["gameElo"], m["gameRanked"] = elo, n
