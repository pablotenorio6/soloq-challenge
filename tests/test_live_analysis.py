"""Tests for scripts/soloq/live_analysis.py (the ten players of a live game) and its place in the pass. No network."""
from __future__ import annotations

import json
import re
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import update  # noqa: E402
from soloq import live_analysis as la, riot  # noqa: E402
from test_ingest import CONFIG, NOW, PLAYERS, FakeClient  # noqa: E402

ROUTES = ("euw1", "europe", "europe")
GAME_ID = "8071177507"
# (championId, spell1, spell2) per participant: blue 0-4, red 5-9. Smite (11) on 1 and 6.
PICKS = [(122, 4, 12), (64, 4, 11), (103, 4, 14), (222, 4, 7), (412, 4, 3),
         (86, 12, 4), (254, 11, 4), (61, 4, 14), (51, 7, 4), (117, 4, 3)]
TAGS = {122: "Fighter", 64: "Fighter", 103: "Mage", 222: "Marksman", 412: "Support",
        86: "Fighter", 254: "Fighter", 61: "Mage", 51: "Marksman", 117: "Support"}


def spectator(challenge_puuid: str = "pu-0", game_id: str = GAME_ID) -> dict:
    parts = []
    for i, (champ, s1, s2) in enumerate(PICKS):
        parts.append({"puuid": challenge_puuid if i == 0 else f"pu-{i}", "teamId": 100 if i < 5 else 200,
                      "championId": champ, "spell1Id": s1, "spell2Id": s2, "riotId": f"P{i}#EUW",
                      "profileIconId": 10 + i, "bot": False, "lastSelectedSkinIndex": i,
                      "perks": {"perkIds": [8112], "perkStyle": 8100, "perkSubStyle": 8200}})
    return {"gameId": int(game_id), "mapId": 11, "gameMode": "CLASSIC", "gameType": "MATCHED", "platformId": "EUW1",
            "gameQueueConfigId": 420, "gameStartTime": 1796839333596, "gameLength": 300,
            "bannedChampions": [{"championId": 1, "teamId": 100, "pickTurn": 1},
                                {"championId": -1, "teamId": 200, "pickTurn": 6}],
            "observers": {"encryptionKey": "x"}, "participants": parts}


def raw_match(mid: str, players: list, end_ms: int, win_team: int = 100) -> dict:
    """A raw match-v5 answer with the given (puuid, teamId, championId, position) participants."""
    parts = []
    for n, (puuid, team, champ, pos) in enumerate(players):
        parts.append({"puuid": puuid, "riotIdGameName": puuid, "riotIdTagline": "X", "teamId": team,
                      "championId": champ, "championName": f"C{champ}", "teamPosition": pos, "win": team == win_team,
                      "kills": 5, "deaths": 2, "assists": 7, "totalMinionsKilled": 150, "neutralMinionsKilled": 10,
                      "summonerLevel": 30 + n, "gameEndedInEarlySurrender": False})
    return {"metadata": {"matchId": mid, "participants": [p[0] for p in players]},
            "info": {"gameDuration": 1800, "gameEndTimestamp": end_ms, "queueId": 420, "participants": parts}}


class Client:
    """Answers league, mastery, match ids and matches for pu-1…pu-9; counts requests like RiotClient."""

    def __init__(self, matches: dict | None = None, fail: dict | None = None):
        self.calls = 0
        self.urls: list[str] = []
        self.matches = matches or {}
        self.fail = fail or {}

    def get(self, url: str):
        self.calls += 1
        self.urls.append(url)
        for pattern, exc in self.fail.items():
            if pattern in url:
                raise exc
        m = re.search(r"/entries/by-puuid/pu-(\d+)$", url)
        if m:
            i = int(m.group(1))
            if i == 9:
                return []  # unranked
            return [{"queueType": "RANKED_SOLO_5x5", "tier": "GOLD", "rank": "II", "leaguePoints": 40 + i,
                     "wins": 20 + i, "losses": 18, "hotStreak": i == 2, "veteran": False, "freshBlood": i == 3,
                     "inactive": False, "puuid": f"pu-{i}"}]
        m = re.search(r"/champion-masteries/by-puuid/(pu-\d+)$", url)
        if m:
            if m.group(1) == "pu-4":
                return None  # 404: never played anything (first time)
            return [{"championId": 1, "championLevel": 20, "championPoints": 200000, "lastPlayTime": 1, "puuid": "x"},
                    {"championId": PICKS[int(m.group(1)[3:])][0], "championLevel": 7, "championPoints": 50000,
                     "lastPlayTime": 1796000000000, "milestoneGrades": ["A", "S-"], "championSeasonMilestone": 2}]
        m = re.search(r"/matches/by-puuid/pu-(\d+)/ids", url)
        if m:
            i = int(m.group(1))
            return [f"EUW1_{i}00{k}" for k in range(la.FORM_GAMES)]
        m = re.search(r"/matches/(EUW1_\d+)$", url)
        if m:
            mid = m.group(1)
            if mid in self.matches:
                return self.matches[mid]
            i = int(mid[5:-3])
            k = int(mid[-1])
            return raw_match(mid, [(f"pu-{i}", 100, PICKS[i][0], "MIDDLE")], 1796000000000 - k * 3600_000,
                             win_team=100 if k % 3 else 200)
        raise AssertionError(f"unexpected URL {url}")


CHALLENGE = [{"key": "p0#euw", "riotId": "P0#EUW", "level": 300,
              "rank": {"tier": "PLATINUM", "division": "IV", "lp": 10, "wins": 30, "losses": 25, "hotStreak": False},
              "matches": [{"id": "EUW1_1", "end": 1, "duration": 1800, "champion": "Darius", "position": "TOP",
                           "win": True, "remake": False, "kills": 3, "deaths": 1, "assists": 4, "cs": 200}]}]


def run(data_dir: Path, client, budget: int, games=None, now=NOW, **kw):
    games = {GAME_ID: spectator()} if games is None else games
    return la.run(client, ROUTES, data_dir, games, {"pu-0": "p0#euw"}, CHALLENGE, now, budget,
                  tags_loader=lambda v: TAGS, **kw)


def read(data_dir: Path, gid: str = GAME_ID) -> dict:
    return json.loads((data_dir / "live" / f"{gid}.json").read_text(encoding="utf-8"))


class AnalysisTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_first_pass_spends_the_budget_on_rank_then_mastery(self):
        client = Client()
        out = run(self.dir, client, budget=19)
        self.assertEqual(out["calls"], 19)
        self.assertEqual(out["stoppedBy"], "budget")
        urls = client.urls
        self.assertEqual(sum("/entries/by-puuid/" in u for u in urls), 9)  # not the challenge player
        self.assertEqual(sum("/champion-masteries/" in u for u in urls), 10)
        doc = read(self.dir)
        self.assertEqual(len(doc["participants"]), 10)
        self.assertTrue(all(p["rankRead"] and p["masteryRead"] for p in doc["participants"]))
        self.assertEqual(doc["progress"]["rank"], 10)
        self.assertFalse(doc["progress"]["done"])
        self.assertEqual(doc["calls"], 19)

    def test_no_puuid_is_written(self):
        run(self.dir, Client(), budget=200)
        raw = (self.dir / "live" / f"{GAME_ID}.json").read_text(encoding="utf-8")
        self.assertNotIn("puuid", raw.lower())
        self.assertNotRegex(raw, r"pu-\d")

    def test_later_passes_do_not_repeat_rank_or_mastery(self):
        run(self.dir, Client(), budget=19)
        client = Client()
        run(self.dir, client, budget=15, now=NOW + timedelta(minutes=3))
        self.assertFalse(any("/entries/" in u or "/champion-masteries/" in u for u in client.urls))
        self.assertEqual(sum("/ids?" in u for u in client.urls), 9)
        doc = read(self.dir)
        self.assertEqual(doc["firstSeenAt"], "2026-12-09T12:00:00Z")
        self.assertEqual(doc["seenAt"], "2026-12-09T12:03:00Z")

    def test_round_robin_gives_everyone_their_newest_game_first(self):
        run(self.dir, Client(), budget=19 + 9 + 9)
        doc = read(self.dir)
        third = [p for p in doc["participants"] if not p.get("key")]
        self.assertTrue(all(len(p["form"]["games"]) == 1 for p in third))
        self.assertTrue(all(p["form"]["games"][0]["id"].endswith("000") for p in third))

    def test_complete_analysis(self):
        out = run(self.dir, Client(), budget=500)
        self.assertEqual(out["calls"], 19 + 9 + 9 * la.FORM_GAMES)
        self.assertIsNone(out["stoppedBy"])
        doc = read(self.dir)
        self.assertTrue(doc["progress"]["done"])
        p2 = doc["participants"][2]
        self.assertEqual(p2["rank"]["tier"], "GOLD")
        self.assertTrue(p2["rank"]["hotStreak"])
        self.assertEqual(p2["mastery"]["points"], 50000)
        self.assertEqual(p2["mastery"]["rank"], 2)
        self.assertEqual(p2["mastery"]["grades"], ["A", "S-"])
        self.assertEqual(p2["champions"], 2)
        self.assertEqual(len(p2["form"]["games"]), la.FORM_GAMES)
        self.assertEqual(p2["level"], 30)
        self.assertEqual(p2["skin"], 2)
        self.assertEqual(p2["perks"], {"ids": [8112], "style": 8100, "sub": 8200})
        self.assertIsNone(doc["participants"][9]["rank"])  # unranked
        self.assertIsNone(doc["participants"][4]["mastery"])  # first time
        p0 = doc["participants"][0]
        self.assertEqual(p0["key"], "p0#euw")
        self.assertEqual(p0["rank"]["tier"], "PLATINUM")
        self.assertEqual(p0["form"]["source"], "challenge")
        self.assertEqual([b["championId"] for b in doc["bans"]], [1, -1])
        self.assertEqual(doc["gameStart"][:4], "2026")
        # nothing left: another pass spends nothing
        client = Client()
        run(self.dir, client, budget=500)
        self.assertEqual(client.calls, 0)

    def test_roles_follow_smite_and_tags(self):
        run(self.dir, Client(), budget=0)
        roles = [p["role"] for p in read(self.dir)["participants"]]
        self.assertEqual(roles[1], "JUNGLE")
        self.assertEqual(roles[6], "JUNGLE")
        self.assertEqual(roles[3], "BOTTOM")
        self.assertEqual(roles[4], "UTILITY")
        self.assertEqual(sorted(roles[:5]), sorted(la.ROLES))

    def test_zero_budget_still_writes_the_free_part(self):
        client = Client()
        out = run(self.dir, client, budget=0)
        self.assertEqual(client.calls, 0)
        self.assertEqual(out["stoppedBy"], "budget")
        doc = read(self.dir)
        self.assertEqual(doc["participants"][3]["spells"], [4, 7])
        self.assertEqual(doc["participants"][0]["rank"]["tier"], "PLATINUM")  # challenge: from state

    def test_shared_match_counts_for_both_and_marks_a_duo(self):
        shared = raw_match("EUW1_1000", [("pu-1", 100, 64, "JUNGLE"), ("pu-2", 100, 103, "MIDDLE")], 1796000000000)
        client = Client(matches={"EUW1_1000": shared})
        run(self.dir, client, budget=500)
        doc = read(self.dir)
        p2 = doc["participants"][2]
        self.assertIn("EUW1_1000", [g["id"] for g in p2["form"]["games"]] + list(doc["premades"]))
        self.assertEqual(doc["premades"].get("EUW1_1000"), ["P1#EUW", "P2#EUW"])
        self.assertEqual(sum(u.endswith("/EUW1_1000") for u in client.urls), 1)

    def test_stored_match_costs_no_request(self):
        (self.dir / "matches").mkdir()
        stored = {"schema": 2, "id": "EUW1_5000", "queueId": 420, "end": 1796000000000, "duration": 1700,
                  "remake": False, "participants": [
                      {"riotId": "P5#EUW", "teamId": 200, "championId": 86, "championName": "Garen",
                       "teamPosition": "TOP", "win": True, "kills": 9, "deaths": 1, "assists": 3},
                      {"riotId": "P0#EUW", "key": "p0#euw", "teamId": 100, "championId": 122, "championName": "Darius",
                       "teamPosition": "TOP", "win": False}]}
        (self.dir / "matches" / "EUW1_5000.json").write_text(json.dumps(stored), encoding="utf-8")
        client = Client()
        run(self.dir, client, budget=500)
        self.assertFalse(any(u.endswith("/EUW1_5000") for u in client.urls))
        p5 = read(self.dir)["participants"][5]
        self.assertEqual(p5["form"]["games"][0]["k"], 9)
        self.assertEqual(p5["met"], [{"key": "p0#euw", "with": 0, "against": 1, "winsWith": 0, "winsAgainst": 0}])

    def test_key_refused_stops_without_raising(self):
        client = Client(fail={"/entries/": riot.KeyProblem("HTTP 403")})
        out = run(self.dir, client, budget=50)
        self.assertEqual(out["stoppedBy"], "key")
        self.assertEqual(client.calls, 1)
        self.assertTrue((self.dir / "live" / f"{GAME_ID}.json").exists())

    def test_a_failing_player_is_skipped_and_given_up_after_three_passes(self):
        for _ in range(3):
            run(self.dir, Client(fail={"/entries/by-puuid/pu-5": RuntimeError("boom")}), budget=19)
        p5 = read(self.dir)["participants"][5]
        self.assertTrue(p5["rankRead"])
        self.assertIsNone(p5["rank"])

    def test_unranked_queue_spends_nothing(self):
        game = spectator()
        game["gameQueueConfigId"] = 450
        client = Client()
        run(self.dir, client, budget=50, games={GAME_ID: game})
        self.assertEqual(client.calls, 0)
        doc = read(self.dir)
        self.assertFalse(doc["analysis"])
        self.assertTrue(doc["progress"]["done"])

    def test_finished_game_file_is_deleted(self):
        run(self.dir, Client(), budget=19)
        out = run(self.dir, Client(), budget=19, games={})
        self.assertEqual(out["files"], 1)
        self.assertFalse((self.dir / "live" / f"{GAME_ID}.json").exists())

    def test_kept_for_a_while_when_spectator_failed(self):
        run(self.dir, Client(), budget=0)
        run(self.dir, Client(), budget=0, games={}, now=NOW + timedelta(minutes=5), keep_on_error=True)
        self.assertTrue((self.dir / "live" / f"{GAME_ID}.json").exists())
        run(self.dir, Client(), budget=0, games={}, now=NOW + timedelta(minutes=20), keep_on_error=True)
        self.assertFalse((self.dir / "live" / f"{GAME_ID}.json").exists())

    def test_unchanged_file_is_not_rewritten(self):
        run(self.dir, Client(), budget=500)
        out = run(self.dir, Client(), budget=500)
        self.assertEqual(out["files"], 0)


class SpectatorDedupTest(unittest.TestCase):
    def test_teammates_share_one_spectator_request(self):
        from soloq import live
        game = spectator()
        game["participants"][1]["puuid"] = "pu-b"

        class C:
            calls = 0
            urls = []

            def get(self, url):
                self.calls += 1
                self.urls.append(url)
                return game if url.endswith("/pu-0") else None

        c = C()
        entries, games, errors = live.fetch_games(c, "euw1", {"pu-0": "a#1", "pu-b": "b#2", "pu-c": "c#3"}, NOW)
        self.assertEqual([e["key"] for e in entries], ["a#1", "b#2"])
        self.assertEqual(c.calls, 2)  # pu-0 and pu-c; pu-b came with pu-0's game
        self.assertEqual(list(games), [GAME_ID])
        self.assertEqual(errors, 0)


class LiveClient(FakeClient):
    """Collector fixtures + one live game for Teno + the analysis endpoints."""

    def __init__(self, live_game=True, **kw):
        super().__init__(**kw)
        self.live_game = live_game
        self.extra = Client()

    def get(self, url: str):
        teno = PLAYERS["sportmild#3294"][0]
        if "/active-games/by-summoner/" in url:
            self.calls += 1
            self.urls.append(url)
            return spectator(teno) if self.live_game and url.endswith(teno) else None
        if re.search(r"/(entries|champion-masteries)/by-puuid/pu-|/matches/by-puuid/pu-|/matches/EUW1_\d00\d$", url):
            self.calls += 1
            self.urls.append(url)
            return self.extra.get(url)
        if "/champion-masteries/" in url:
            self.calls += 1
            self.urls.append(url)
            return []
        return super().get(url)


class CollectorTest(unittest.TestCase):
    def test_pass_stays_under_the_cap_and_cleans_up(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            client = LiveClient()
            state, _ = update.run(CONFIG, {}, "test-key", NOW, data, client=client, ddragon=lambda fallback: "16.23.1")
            # the analysis spends only what PASS_CAP leaves; the lobby ranks may add their minimum on top
            self.assertLessEqual(client.calls, max(update.PASS_CAP, client.calls - state["meta"]["liveAnalysis"]["calls"])
                                 + update.LOBBY_FAST_MIN)
            self.assertLessEqual(state["meta"]["liveAnalysis"]["calls"], update.ANALYSIS_MAX)
            self.assertEqual(state["live"][0]["gameId"], GAME_ID)
            doc = read(data)
            self.assertEqual(next(p for p in doc["participants"] if p.get("key"))["key"], "sportmild#3294")
            self.assertNotIn("puuid", json.dumps(doc).lower())
            # the game ends: the file goes
            state2, changed = update.run(CONFIG, state, "test-key", NOW + timedelta(minutes=3), data,
                                         client=LiveClient(live_game=False), ddragon=lambda fallback: "16.23.1")
            self.assertEqual(state2["live"], [])
            self.assertFalse((data / "live" / f"{GAME_ID}.json").exists())
            self.assertTrue(changed)

    def test_no_key_removes_old_live_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            (data / "live").mkdir()
            (data / "live" / "123.json").write_text("{}", encoding="utf-8")
            update.run(CONFIG, {}, "", NOW, data, ddragon=lambda fallback: "16.23.1")
            self.assertFalse((data / "live" / "123.json").exists())


if __name__ == "__main__":
    unittest.main()
