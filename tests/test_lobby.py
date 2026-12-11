"""Tests for scripts/soloq/lobby.py: the ranks of every game and the median behind the "Elo estimado"."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

from soloq import lobby  # noqa: E402


def entry(tier, div, lp):
    return [{"queueType": "RANKED_FLEX_SR", "tier": "IRON", "rank": "IV", "leaguePoints": 0},
            {"queueType": "RANKED_SOLO_5x5", "tier": tier, "rank": div, "leaguePoints": lp}]


class FakeClient:
    """match-v5 game with ten players; ours are puuid-0 (team 100) and puuid-5 (team 200)."""

    def __init__(self, ranks):
        self.ranks = ranks  # puuid -> league entries (missing: unranked)
        self.calls = 0
        self.urls = []

    def get(self, url):
        self.calls += 1
        self.urls.append(url)
        if "/league/v4/" in url:
            return self.ranks.get("puuid-" + url.rsplit("-", 1)[1], [])
        mid = url.rsplit("/", 1)[1]
        return {"metadata": {"matchId": mid}, "info": {"gameEndTimestamp": 1_000, "participants": [
            {"puuid": f"puuid-{i}" if i in (0, 5) else f"{mid}-puuid-{i}", "teamId": 100 if i < 5 else 200,
             "riotIdGameName": f"P{i}", "riotIdTagline": "T"} for i in range(10)]}}


class LobbyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_rank_score_matches_the_web_scale(self):
        self.assertEqual(lobby.rank_score({"tier": "IRON", "rank": "IV", "leaguePoints": 0}), 0)
        self.assertEqual(lobby.rank_score({"tier": "GOLD", "rank": "II", "leaguePoints": 40}), 3 * 400 + 200 + 40)
        self.assertEqual(lobby.rank_score({"tier": "MASTER", "rank": "I", "leaguePoints": 120}), 2920)
        self.assertIsNone(lobby.rank_score(None))
        self.assertIsNone(lobby.rank_score({"tier": "UNRANKED"}))

    def test_median_leaves_out_the_challenge_players_and_the_unranked(self):
        ranks = {f"puuid-{i}": entry("GOLD", "IV", 10 * i) for i in range(1, 9)}  # 9: unranked
        ranks["puuid-0"] = ranks["puuid-5"] = entry("DIAMOND", "I", 99)  # ours: never asked nor counted
        client = FakeClient(ranks)
        res = lobby.update(client, "euw1", "europe", self.dir, ["EUW1_1"], {}, 50, "2026-12-11T10:00:00Z",
                           {"puuid-0": "a#1"}, {"p5#t"})
        self.assertEqual(res["done"], 1)
        self.assertFalse(any(u.endswith("/puuid-0") or u.endswith("/puuid-5") for u in client.urls))
        data = lobby.load(self.dir)
        rows = data["matches"]["EUW1_1"]["players"]
        self.assertEqual([r[2] for r in rows if r[2]], ["a#1", "p5#t"])
        self.assertNotIn("puuid", json.dumps(data))
        # others ranked: 10,20,30,40 (team 100) and 60,70,80 (team 200) over Gold IV -> median 40
        self.assertEqual(lobby.game_elo(data["matches"]["EUW1_1"]), (1200 + 40, 7))

    def test_request_budget_and_backfill(self):
        client = FakeClient({})
        ids = [f"EUW1_{i}" for i in range(5)]
        res = lobby.update(client, "euw1", "europe", self.dir, ids, {}, 25, "t", {}, set())
        self.assertEqual((res["done"], res["pending"]), (2, 3))
        self.assertLessEqual(client.calls, 25)
        res = lobby.update(FakeClient({}), "euw1", "europe", self.dir, ids[:4], {}, 100, "t", {}, set())
        self.assertEqual(res["done"], 2)
        self.assertEqual(sorted(lobby.load(self.dir)["matches"]), ids[:4])  # EUW1_4 left the challenge

    def test_annotate_needs_enough_ranked_players(self):
        data = {"matches": {
            "A": {"players": [[100, 1000, None], [100, 1100, None], [200, 1300, None], [200, None, "x#1"]]},
            "B": {"players": [[100, 1000, None], [200, 1100, None], [200, None, None]]},
        }}
        players = [{"matches": [{"id": "A", "team": 200}, {"id": "B", "team": 100, "gameElo": 5}]}]
        lobby.annotate(players, data)
        a, b = players[0]["matches"]
        self.assertEqual((a["gameElo"], a["gameRanked"]), (1100, 3))
        self.assertNotIn("gameElo", b)

    def test_recent_ids_takes_the_last_games_of_each_player(self):
        players = [
            {"matches": [{"id": f"A{i}", "end": i} for i in range(8)] + [{"id": "R", "end": 99, "remake": True}]},
            {"matches": [{"id": "A7", "end": 7}, {"id": "B1", "end": 50}]},
        ]
        self.assertEqual(lobby.recent_ids(players, 3), ["B1", "A7", "A6", "A5"])

    def test_median_even_count(self):
        self.assertEqual(lobby.median([1000, 1100, 1200, 1301]), 1150)
        self.assertIsNone(lobby.median([]))


if __name__ == "__main__":
    unittest.main()
