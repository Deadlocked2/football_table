"""
Data checks run by the build on every season CSV.

Errors stop the publish, so the last good version of the site stays live.
Warnings are published anyway and listed on the Enter results page.

Nights that are known to be fine can be listed in known_ok.json. Their warnings
are not reported; errors always are.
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
    from league import load_aliases as load
    return load(Path(data_dir) / "aliases.csv")


def check_season(path, season, players=None, check_new_names=False, known_ok=frozenset(), aliases=None):
    """Returns (errors, warnings): lists of dicts with season, line, date and message."""
    errors, warnings = [], []

    def add(kind, line, date, msg):
        item = {"season": season, "line": line, "date": date, "message": msg}
        if kind == "warning" and (season, date) in known_ok:
            return  # a night that has been checked and marked OK (errors are always reported)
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
                if not re.fullmatch(r"\d{2}/\d{2}/\d{4}", date):
                    raise ValueError
                datetime.strptime(date, "%d/%m/%Y")
            except ValueError:
                add("error", line_no, date, f"'{date}' is not a dd/mm/yyyy date (two-digit day and month)")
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
        check_night(night, date, first_line, add)

    if check_new_names and players is not None:
        seen = set()
        for r in rows:
            n = r["name"]
            if not is_ringer(n) and n not in players and n not in seen:
                seen.add(n)
                add("warning", r["line"], r["date"],
                    f"'{n}' isn't on the players list. Check the spelling, or add them to data/players.csv")

    return errors, warnings


def side_numbers(real):
    """Same rule as league.side_numbers: rows in CSV order; a new side starts when the colour and
    score change from the row before and were already used that night, or when a name repeats.
    Returns a list of numbers (0 for the first Whites 10-8 of the night, 1 for a second one...)."""
    count, prev, names, out = {}, None, set(), []
    for r in real:
        key = (r["team"], r["gf"], r["ga"])
        if key != prev or r["name"] in names:
            count[key] = count.get(key, -1) + 1
            prev, names = key, set()
        names.add(r["name"])
        out.append(count[key])
    return out


def check_night(night, date, first_line, add):
    rows_per_name = Counter(r["name"] for r in night)

    def is_bonus(r):  # same rule as league.score_games
        return r["gf"] == 0 and r["ga"] == 0 and rows_per_name[r["name"]] > 1 and not is_ringer(r["name"])

    real = [r for r in night if not is_bonus(r)]
    for r, n in zip(real, side_numbers(real)):
        r["side"] = n
    sides = Counter((r["team"], r["gf"], r["ga"], r["side"]) for r in real)
    same_score_hint = (" If two games that night had the same score, enter each game's two teams together, "
                       "one game after the other.")

    # Scores must mirror: Whites 18-21 needs a Colours 21-18 on the same night
    for (team, gf, ga, n) in sides:
        if gf == 0 and ga == 0:
            continue  # NoGame* weeks and 0-0 rows are checked below
        if not any(t != team and g == ga and a == gf and m == n for (t, g, a, m) in sides):
            hint = same_score_hint if any(k[:3] == (team, gf, ga) and k[3] != n for k in sides) else ""
            add("error", first_line, date, f"{team} {gf}-{ga} has no opposing team with {ga}-{gf} on {date}.{hint}")

    # Teams should have 5 players. More than 8 means two teams have been run together.
    for (team, gf, ga, n), count in sides.items():
        if gf == 0 and ga == 0:
            continue
        if count > 8:
            add("error", first_line, date, f"{team} ({gf}-{ga}) has {count} players on {date}, so two teams "
                                           f"have been run together.{same_score_hint}")
        elif count != 5:
            add("warning", first_line, date, f"{team} ({gf}-{ga}) has {count} players on {date}, not 5")

    # A 0-0 row for someone with no other game that night counts as a real draw. Fine for a real
    # 0-0 game (both teams have 0-0 rows), but a lone one is probably a bonus row for a missing game.
    zero_teams = {r["team"] for r in real if r["gf"] == 0 and r["ga"] == 0 and not r["name"].startswith("NoGame")}
    if len(zero_teams) < 2:
        for r in real:
            if r["gf"] == 0 and r["ga"] == 0 and not is_ringer(r["name"]) and not r["name"].startswith("NoGame"):
                add("warning", r["line"], date, f"'{r['name']}' has a 0-0 row but no other game on {date}, so it "
                                                f"counts as a real draw. Is their other game missing?")

    # The same player twice in one game, or in more games than were played that night
    first_team = real[0]["team"] if real else ""
    def game_of(r):
        score = (r["gf"], r["ga"]) if r["team"] == first_team else (r["ga"], r["gf"])
        return score, r["side"]
    games = {game_of(r) for r in real if not (r["gf"] == 0 and r["ga"] == 0)}
    n_games = max(1, len(games))
    per_game = Counter((r["name"], game_of(r)) for r in real)
    flagged = set()
    for (name, _), n in per_game.items():
        if n > 1 and not is_ringer(name) and name not in flagged:
            flagged.add(name)
            add("warning", first_line, date, f"'{name}' appears twice in the same game on {date}")
    for name, n in Counter(r["name"] for r in real).items():
        if n > n_games and name not in flagged and not is_ringer(name):
            add("warning", first_line, date, f"'{name}' appears {n} times on {date}")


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
                    try:
                        latest[n] = (int(s[1:]), datetime.strptime((r.get("Date") or "").strip(), "%d/%m/%Y"))
                    except ValueError:
                        pass  # a bad date is reported as an error by check_season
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
