"""
Checks that the website's numbers match the notebooks, for every season.

    python site/check_against_notebooks.py

It runs the code cells of code/LatchTable.ipynb and code/Create_Stats.ipynb
themselves (not a copy), on each season CSV, and compares their tables with what
site/league.py produces. The build runs this first, so a change to the rules in
either place that makes them disagree stops the site from publishing.

Rows whose order isn't fixed by the rules (players level on both Pts and GD) are
compared as a group, because LatchTable's sort doesn't promise an order for ties.
"""
import json
import os
import re
import sys
import tempfile
import types
from pathlib import Path

os.environ.setdefault("MPLBACKEND", "Agg")

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CODE = ROOT / "code"
DATA = ROOT / "data"
sys.path.insert(0, str(HERE))
import league as lg  # noqa: E402


# ---------------------------------------------------------------------------
# Run notebook code without Jupyter
# ---------------------------------------------------------------------------
def _stub_modules():
    """display() does nothing, and dataframe_image's .dfi.export() does nothing."""
    ipy = types.ModuleType("IPython")
    ipy_display = types.ModuleType("IPython.display")
    ipy_display.display = lambda *a, **k: None
    ipy.display = ipy_display
    sys.modules.setdefault("IPython", ipy)
    sys.modules.setdefault("IPython.display", ipy_display)
    if "dataframe_image" not in sys.modules:
        dfi = types.ModuleType("dataframe_image")
        dfi.export = lambda *a, **k: None
        sys.modules["dataframe_image"] = dfi
    try:
        import matplotlib.pyplot  # noqa: F401
    except ImportError:          # the build doesn't need charts drawn, so matplotlib is optional
        mpl = types.ModuleType("matplotlib")
        mpl.pyplot = types.ModuleType("matplotlib.pyplot")
        sys.modules["matplotlib"] = mpl
        sys.modules["matplotlib.pyplot"] = mpl.pyplot
    if not hasattr(pd.DataFrame, "dfi"):
        @pd.api.extensions.register_dataframe_accessor("dfi")
        class _Dfi:  # noqa: D401
            def __init__(self, obj):
                self._obj = obj

            def export(self, *a, **k):
                return None


def code_cells(nb_path):
    nb = json.loads(Path(nb_path).read_text(encoding="utf-8"))
    return ["".join(c["source"]) for c in nb["cells"] if c["cell_type"] == "code"]


def run_latchtable(season_file):
    """Runs LatchTable's code cell (functions only) and builds its table for one season."""
    src = code_cells(CODE / "LatchTable.ipynb")[0]
    src = src.split("# Usage:")[0]           # keep the function definitions, not the hard-coded run
    ns = {"display": lambda *a, **k: None}
    exec(compile(src, "LatchTable.ipynb", "exec"), ns)
    with tempfile.TemporaryDirectory() as tmp:
        table = ns["create_league_table"](season_file, data_dir=DATA.as_posix() + "/",
                                          output_path=os.path.join(tmp, "table.png"))
    return table


def run_create_stats(season_file):
    """Runs Create_Stats' code cells (everything except the charts) for one season."""
    cells = code_cells(CODE / "Create_Stats.ipynb")
    ns = {"display": lambda *a, **k: None, "print": lambda *a, **k: None}
    tmp = tempfile.mkdtemp()
    for src in cells:
        if "plot_save_bumpchart" in src or "def bumpchart(" in src:
            continue                          # charts: positions are compared via build_positions
        # Point the settings cell at this season and folder. Paths use forward slashes (fine on
        # Windows too), and the replacement is a function so re.sub doesn't treat \ as an escape.
        settings = {"SEASON": season_file, "DATA_DIR": DATA.as_posix() + "/", "OUTPUT_DIR": Path(tmp).as_posix() + "/"}
        for var, value in settings.items():
            src = re.sub(rf'^{var}\s*=.*$', lambda m, v=var, x=value: f"{v} = {x!r}", src, flags=re.M)
        exec(compile(src, "Create_Stats.ipynb", "exec"), ns)
    return ns


# ---------------------------------------------------------------------------
# Comparison helpers
# ---------------------------------------------------------------------------
class Report:
    def __init__(self):
        self.problems = []
        self.notes = []
        self.checked = 0
        self.double_headers = {}

    def same(self, season, what, a, b):
        self.checked += 1
        if not _equal(a, b):
            self.problems.append(f"{season} {what}: notebook {a!r} vs site {b!r}")


def _equal(a, b):
    if isinstance(a, (float, np.floating)) or isinstance(b, (float, np.floating)):
        try:
            if pd.isna(a) and pd.isna(b):
                return True
            return abs(float(a) - float(b)) < 1e-9
        except (TypeError, ValueError):
            return False
    try:
        if pd.isna(a) and pd.isna(b):
            return True
    except (TypeError, ValueError):
        pass
    return a == b


def same_form(a, b):
    """Form strings match, allowing two games on the same night to be in either order."""
    return a == b or sorted(str(a).split()) == sorted(str(b).split())


def compare_frames(rep, season, what, nb, site, cols, key=None):
    """Same rows (by key column or index) and same values in cols."""
    nb = nb.set_index(key) if key else nb
    site = site.set_index(key) if key else site
    rep.same(season, f"{what} rows", sorted(map(str, nb.index)), sorted(map(str, site.index)))
    for idx in nb.index:
        if idx not in site.index:
            continue
        for c in cols:
            a, b = _py(nb.loc[idx, c]), _py(site.loc[idx, c])
            if c == "Form" and a != b and same_form(a, b) and idx in rep.double_headers.get(season, set()):
                rep.checked += 1
                rep.notes.append(f"{season} {what} [{idx}] Form: notebook {a} vs site {b}. Same results; "
                                 f"two games on one night are shown in CSV order on the site.")
                continue
            rep.same(season, f"{what} [{idx}] {c}", a, b)


def _py(v):
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.floating,)):
        return float(v)
    return v


def compare_order(rep, season, what, nb_names, site_names, nb_keys):
    """Same order, except that players tied on the sort key may swap within their group."""
    rep.checked += 1
    if list(nb_names) == list(site_names):
        return
    groups_nb, groups_site = [], []
    for names, groups in ((nb_names, groups_nb), (site_names, groups_site)):
        last = None
        for n in names:
            k = nb_keys[n]
            if k != last:
                groups.append(set())
                last = k
            groups[-1].add(n)
    if groups_nb != groups_site:
        rep.problems.append(f"{season} {what} order differs: notebook {list(nb_names)} vs site {list(site_names)}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def check_season(rep, season):
    sf = f"{season}_results"
    games = lg.load_season(DATA / f"{sf}.csv")
    league, ringers, played = lg.split(games)
    if league.empty:
        return
    site_table = lg.league_table(league)
    cols = ["MP", "W", "D", "L", "MW", "ML", "GF", "GA", "GD", "Par%", "W%", "Pts", "Form"]

    # --- LatchTable -------------------------------------------------------
    lt = run_latchtable(sf).rename(columns={"TNFer": "Name"})
    rep.same(season, "LatchTable gameweek label", lt.index.name, site_table.index.name)
    keys = {n: (p, g) for n, p, g in zip(site_table["Name"], site_table["Pts"], site_table["GD"])}
    compare_frames(rep, season, "LatchTable", lt.reset_index(drop=True), site_table.reset_index(drop=True),
                   cols, key="Name")
    compare_order(rep, season, "LatchTable order", lt["Name"], site_table["Name"], keys)

    rep.double_headers[season] = set(
        league.groupby(["Name", "Date"]).size().loc[lambda x: x > 1].index.get_level_values(0))

    # --- Create_Stats -----------------------------------------------------
    try:
        ns = run_create_stats(sf)
    except KeyError as exc:
        # Create_Stats can't run until some pair has MIN_GAMES_TOGETHER games together (early season).
        rep.notes.append(f"{season}: Create_Stats doesn't run on this season yet ({exc!r}, too few games "
                         f"together); only the league table was compared.")
        return
    nb_league = ns["league"]
    nb_played = ns["played"]

    t = ns["league_table"](nb_league)
    compare_frames(rep, season, "Create_Stats table", t.reset_index(drop=True), site_table.reset_index(drop=True),
                   cols, key="Name")
    compare_order(rep, season, "Create_Stats table order", t["Name"], site_table["Name"], keys)

    # Bump chart positions
    nb_pos = ns["build_positions"](nb_league)
    site_pos = lg.build_positions(league)
    rep.same(season, "bump chart players", sorted(nb_pos.index), sorted(site_pos.index))
    rep.same(season, "bump chart weeks", list(nb_pos.columns), list(site_pos.columns))
    for gw in site_pos.columns:
        tot = lg.get_totals(league[league["Gameweek"] <= int(gw[2:])], int(gw[2:]))
        k = {n: (p, g) for n, p, g in zip(tot.index, tot["Pts"], tot["GD"])}
        compare_order(rep, season, f"bump chart {gw}",
                      nb_pos[gw].dropna().sort_values().index, site_pos[gw].dropna().sort_values().index, k)

    # Pairings and most/least frequent partner
    nb_pairs, _ = ns["player_combinations"](nb_played)
    site_pairs = lg.player_combinations(played)
    pc = ["Games together", "% of P1 games", "% of P2 games", "Games"]
    nb_pairs["Pair"] = nb_pairs["Player 1"] + " + " + nb_pairs["Player 2"]
    site_pairs["Pair"] = site_pairs["Player 1"] + " + " + site_pairs["Player 2"]
    compare_frames(rep, season, "pairings", nb_pairs, site_pairs, pc, key="Pair")
    if len(site_pairs):
        compare_frames(rep, season, "most/least partner", ns["most_least_frequent_partners"](nb_pairs.drop(columns="Pair")),
                       lg.most_least_frequent_partners(site_pairs.drop(columns="Pair")),
                       ["Most played with", "Most %", "Least played with", "Least %"])

    # Consecutive weeks
    compare_frames(rep, season, "consecutive weeks", ns["consecutive_weeks"](nb_league),
                   lg.consecutive_weeks(league), ["Best streak", "Total weeks"], key="Player")

    # Movers
    nb_mov = ns["table_movements"](nb_league)
    site_mov, then_week = lg.table_movements(league)
    rep.same(season, "movers available", nb_mov is None, site_mov is None)
    if nb_mov is not None and site_mov is not None:
        site_mov = site_mov.rename(columns={"Then": f"GW{then_week}"})
        compare_frames(rep, season, "movers", nb_mov, site_mov, ["Now", f"GW{then_week}", "Change", "Pts", "GD"])

    # Ringers
    nb_r = ns["ringer_stats"](ns["ringers"])
    site_r = lg.ringer_stats(ringers)
    rep.same(season, "ringers available", nb_r is None, site_r is None)
    if nb_r is not None and site_r is not None:
        compare_frames(rep, season, "ringers", nb_r, site_r,
                       ["Games", "W", "D", "L", "MW", "ML", "GF", "GA", "GD", "Pts", "Win%"])

    # Win and loss streaks
    compare_frames(rep, season, "streaks", ns["win_loss_streaks"](nb_played), lg.win_loss_streaks(played),
                   ["Best win streak", "Worst loss streak", "Margie wins", "Margie losses"])

    # Partnership records
    _, nb_bw = ns["partnership_records"](nb_played)
    _, site_bw = lg.partnership_records(played)
    if len(site_bw) or len(nb_bw):
        compare_frames(rep, season, "best/worst partner", nb_bw, site_bw,
                       ["Best partner", "Best W-L-D", "Best Win%", "Worst partner", "Worst W-L-D", "Worst Win%"])


def check_aliases(rep, season, aliases):
    """The site shows one name per person (data/aliases.csv). The notebooks use the raw names, so
    the comparison above runs without aliases. Here: with aliases, the table must be the raw table
    with names swapped, unless two names of one person played in the same season (then they merge)."""
    if not aliases:
        return
    path = DATA / f"{season}_results.csv"
    raw_league, _, _ = lg.split(lg.load_season(path))
    if raw_league.empty:
        return
    merged_league, _, _ = lg.split(lg.load_season(path, aliases))
    raw = lg.league_table(raw_league)
    merged = lg.league_table(merged_league)
    raw_names = set(raw["Name"])
    renamed = sorted(n for n in raw_names if n in aliases)
    people = {}
    for n in raw_names:
        people.setdefault(aliases.get(n, n), []).append(n)
    merges = {k: sorted(v) for k, v in people.items() if len(v) > 1}
    if renamed:
        rep.notes.append(f"{season}: shown under one name: " +
                         ", ".join(f"{n} as {aliases[n]}" for n in renamed))
    if not merges:
        swapped = raw.assign(Name=raw["Name"].map(lambda n: aliases.get(n, n)))
        compare_frames(rep, season, "aliases", swapped.reset_index(drop=True), merged.reset_index(drop=True),
                       ["MP", "W", "D", "L", "GF", "GA", "GD", "Pts", "Form"], key="Name")
        # Players level on Pts and GD are listed alphabetically, so a new name can reorder a tie
        keys = {n: (p, g) for n, p, g in zip(merged["Name"], merged["Pts"], merged["GD"])}
        compare_order(rep, season, "aliases table", swapped["Name"], merged["Name"], keys)
        if list(swapped["Name"]) != list(merged["Name"]):
            moved = [f"{a}/{b}" for a, b in zip(swapped["Name"], merged["Name"]) if a != b]
            rep.notes.append(f"{season}: tied players (same Pts and GD) listed in a new alphabetical order: "
                             f"{', '.join(sorted(set(moved)))}")
    else:
        for k, v in merges.items():
            rep.notes.append(f"{season}: {' and '.join(v)} are combined as {k}, so these numbers differ from the notebooks.")
        for label, i in (("first", 0), ("last", -1)):
            a, b = aliases.get(raw["Name"].iloc[i], raw["Name"].iloc[i]), merged["Name"].iloc[i]
            if a != b:
                rep.notes.append(f"{season}: {label} place changes from {a} to {b} because of combined names.")


def main():
    _stub_modules()
    seasons = sorted((p.name.split("_")[0] for p in DATA.glob("S*_results.csv")),
                     key=lambda s: int(s[1:]))
    rep = Report()
    aliases = lg.load_aliases(DATA / "aliases.csv")
    for s in seasons:
        try:
            check_season(rep, s)
            check_aliases(rep, s, aliases)
        except Exception as exc:
            rep.problems.append(f"{s}: check failed: {exc!r}")
    for n in rep.notes:
        print("NOTE " + n)
    if rep.problems:
        print(f"Site vs notebooks: {len(rep.problems)} difference(s) in {rep.checked} checks")
        for p in rep.problems[:200]:
            print("  " + p)
        sys.exit(1)
    print(f"Site vs notebooks: all {rep.checked} checks match across {', '.join(seasons)}")


if __name__ == "__main__":
    main()
