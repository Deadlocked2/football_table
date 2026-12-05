"""
Data checks run by the build on every season CSV.

Errors stop the publish, so the last good version of the site stays live.
Warnings are published anyway and listed on the Enter results page.

Nights that are known to be fine (for example the S5 double-header nights) are
listed in known_ok.json, and nothing is reported for them.
"""
import csv
import json
import re
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent


def is_ringer(name):
    return "*" in name


def load_known_ok():
    path = HERE / "known_ok.json"
    if not path.exists():
        return set()
    return {(e["season"], e["date"]) for e in json.loads(path.read_text(encoding="utf-8"))}


def load_players(data_dir):
    path = Path(data_dir) / "players.csv"
    if not path.exists():
        return set()
    with open(path, newline="", encoding="utf-8-sig") as f:
        return {r["Name"].strip() for r in csv.DictReader(f) if r.get("Name", "").strip()}


def load_aliases(data_dir):
    path = Path(data_dir) / "aliases.csv"
    if not path.exists():
        return {}
    with open(path, newline="", encoding="utf-8-sig") as f:
        return {r["Alias"].strip(): r["Name"].strip() for r in csv.DictReader(f) if r.get("Alias", "").strip()}


def check_season(path, season, players=None, check_new_names=False, known_ok=frozenset(), aliases=None):
    """Returns (errors, warnings): lists of dicts with season, line, date and message."""
    errors, warnings = [], []

    def add(kind, line, date, msg):
        item = {"season": season, "line": line, "date": date, "message": msg}
        if (season, date) in known_ok:
            return  # a night that has been checked and marked OK
        (errors if kind == "error" else warnings).append(item)

    with open(path, newline="", encoding="utf-8-sig") as f:
        reader = csv.reader(f)
        header = [h.strip() for h in next(reader)]
        if header[:5] != ["Name", "Date", "GF", "GA", "Team"]:
            add("error", 1, "", f"The header should be Name,Date,GF,GA,Team but is {','.join(header)}")
            return errors, warnings
        rows = []
        for line_no, raw in enumerate(reader, start=2):
            raw = (raw + [""] * 5)[:5]
            name, date, gf, ga, team = (c.strip() for c in raw)
            if not any([name, gf, ga]):
                continue  # blank fixture row
            if not date:
                add("error", line_no, "", f"'{name}' has no date")
                continue
            try:
                datetime.strptime(date, "%d/%m/%Y")
            except ValueError:
                add("error", line_no, date, f"'{date}' is not a dd/mm/yyyy date")
                continue
            if not name:
                add("error", line_no, date, "A score with no name")
                continue
            if not gf or not ga:
                add("error", line_no, date, f"'{name}' has a missing score")
                continue
            if not re.fullmatch(r"\d+", gf) or not re.fullmatch(r"\d+", ga):
                add("error", line_no, date, f"'{name}' has a score that isn't a whole number ({gf}-{ga})")
                continue
            if not team:
                add("error", line_no, date, f"'{name}' has no team")
                continue
            if aliases and not is_ringer(name):
                name = aliases.get(name, name)   # check the person, not the spelling
            rows.append({"line": line_no, "name": name, "date": date,
                         "gf": int(gf), "ga": int(ga), "team": team})

    by_date = defaultdict(list)
    for r in rows:
        by_date[r["date"]].append(r)

    for date, night in by_date.items():
        first_line = night[0]["line"]
        sides = Counter((r["team"], r["gf"], r["ga"]) for r in night)

        # Scores must mirror: Whites 18-21 needs a Colours 21-18 on the same night
        for (team, gf, ga) in sides:
            if gf == 0 and ga == 0:
                continue  # double-header bonus rows and NoGame* weeks
            if not any(t != team and g == ga and a == gf for (t, g, a) in sides):
                add("error", first_line, date,
                    f"{team} {gf}-{ga} has no opposing team with {ga}-{gf} on {date}")

        # Teams should have 5 players (0-0 bonus rows aside)
        for (team, gf, ga), n in sides.items():
            if gf == 0 and ga == 0:
                continue
            if n != 5:
                add("warning", first_line, date, f"{team} ({gf}-{ga}) has {n} players on {date}, not 5")

        # The same player twice in one game, or in more games than were played that night
        # (0-0 bonus rows aside; a double-header has a player in both games on purpose)
        real = [r for r in night if not (r["gf"] == 0 and r["ga"] == 0)]
        n_games = max(1, len({(r["team"], r["gf"], r["ga"]) for r in real}) // 2)
        per_game = Counter((r["name"], tuple(sorted([r["gf"], r["ga"]]))) for r in real)
        flagged = set()
        for (name, _), n in per_game.items():
            if n > 1 and not is_ringer(name):
                flagged.add(name)
                add("warning", first_line, date, f"'{name}' appears twice in the same game on {date}")
        for name, n in Counter(r["name"] for r in real).items():
            if n > n_games and name not in flagged and not is_ringer(name):
                add("warning", first_line, date, f"'{name}' appears {n} times on {date}")

    if check_new_names and players is not None:
        seen = set()
        for r in rows:
            n = r["name"]
            if not is_ringer(n) and n not in players and n not in seen:
                seen.add(n)
                add("warning", r["line"], r["date"],
                    f"'{n}' isn't on the players list. Check the spelling, or add them to data/players.csv")

    return errors, warnings


def check_all(data_dir, seasons):
    """seasons: list of season ids in order, e.g. ['S1', ..., 'S6']. New names are checked in the latest."""
    players = load_players(data_dir)
    aliases = load_aliases(data_dir)
    known_ok = load_known_ok()
    errors, warnings = [], []
    for alias, name in aliases.items():
        if alias in players:
            warnings.append({"season": "", "line": 0, "date": "", "message":
                             f"'{alias}' is on the players list but is also an alias of '{name}' in data/aliases.csv"})
        if players and name not in players:
            warnings.append({"season": "", "line": 0, "date": "", "message":
                             f"'{name}' (from data/aliases.csv) isn't on the players list"})
    # The rule: each person is shown under the name they used most recently as a regular.
    latest = {}
    for s in seasons:
        with open(Path(data_dir) / f"{s}_results.csv", newline="", encoding="utf-8-sig") as f:
            for r in csv.DictReader(f):
                n = (r.get("Name") or "").strip()
                if n and not is_ringer(n) and (r.get("GF") or "").strip():
                    latest[n] = (int(s[1:]), datetime.strptime(r["Date"].strip(), "%d/%m/%Y"))
    groups = {}
    for alias, name in aliases.items():
        groups.setdefault(name, {name}).add(alias)
    for name, members in groups.items():
        used = [m for m in members if m in latest]
        if used:
            newest = max(used, key=lambda m: latest[m])
            if newest != name:
                warnings.append({"season": "", "line": 0, "date": "", "message":
                                 f"'{newest}' is the most recent name for '{name}'. In data/aliases.csv and "
                                 f"data/players.csv, show them as '{newest}' and list '{name}' as an alias"})
    for s in seasons:
        e, w = check_season(Path(data_dir) / f"{s}_results.csv", s, players,
                            check_new_names=(s == seasons[-1]), known_ok=known_ok, aliases=aliases)
        errors += e
        warnings += w
    return errors, warnings
