"""
Scoring rules and season stats for the website build.

Copied from code/Create_Stats.ipynb (whose scoring matches code/LatchTable.ipynb),
so the website and the notebooks share one set of rules:

    win by 7 or more  +1.5      win by 1 to 6  +1      draw  +0.5
    loss by 1 to 6    -1        loss by 7+     -1.5

- Ringers (a "*" anywhere in the name) are left out of the table and player stats.
- A deliberate 0-0 row for a player who has another game that night is a
  double-header bonus: it counts in the table (+0.5, and in MP), but not in the
  partner or streak stats.
- Other names a regular has used are shown under one name (data/aliases.csv). Blank fixture
  rows (a date with no name or score) are skipped.
- Two games on one night with the same colour and score are kept apart by CSV row order.

check_against_notebooks.py runs the notebooks' own code on every season and
checks that these functions give the same answers.
"""
from itertools import combinations

import numpy as np
import pandas as pd

MIN_GAMES_TOGETHER = 5   # ignore partnerships with fewer games together
WEEKS_LOOKBACK = 4       # "biggest movers" compares now with this many gameweeks ago
MARGIE = 7               # winning/losing margin that counts as a margie

RESULT_SYMBOL = {1.5: "⏫", 1.0: "🔼", 0.5: "➖", -1.0: "🔽", -1.5: "⏬"}


# ---------------------------------------------------------------------------
# Loading and scoring (Create_Stats cell 3)
# ---------------------------------------------------------------------------
def score_games(df, margie=MARGIE):
    """Adds GD, GamePoints, W/D/L/MW/ML, Result (form symbol), Gameweek and Match."""
    df = df.copy()
    gd = df["GF"] - df["GA"]
    df["GD"] = gd
    df["GamePoints"] = np.select(
        [gd >= margie, gd > 0, gd == 0, gd <= -margie],
        [1.5, 1.0, 0.5, -1.5],
        default=-1.0,
    )
    df["W"] = (gd > 0).astype(int)
    df["D"] = (gd == 0).astype(int)
    df["L"] = (gd < 0).astype(int)
    df["MW"] = (gd >= margie).astype(int)
    df["ML"] = (gd <= -margie).astype(int)
    df["Result"] = df["GamePoints"].map(RESULT_SYMBOL)

    # Gameweeks are the dates league players played on (ringer-only weeks such as NoGame* don't count)
    league_dates = sorted(df.loc[~df["Ringer"], "Date"].unique())
    df["Gameweek"] = df["Date"].map({d: i + 1 for i, d in enumerate(league_dates)})

    # Double-header bonus: a 0-0 row for a player who also has another game that night
    rows_that_night = df.groupby(["Name", "Date"])["Name"].transform("size")
    df["Bonus"] = (df["GF"] == 0) & (df["GA"] == 0) & (rows_that_night > 1) & ~df["Ringer"]

    # One id per team per game, so two games on the same night are kept apart.
    # Website addition: "Side" also keeps apart two games on one night with the same colour and
    # score (e.g. Whites 10-8 twice), using the order of the rows in the CSV. 0 for every
    # other side, so the result is the same as the notebooks' grouping.
    df["Side"] = side_numbers(df)
    df["Match"] = df.groupby(["Date", "Team", "GF", "GA", "Side"]).ngroup()
    return df.sort_values(["Date", "Name"]).reset_index(drop=True)


def side_numbers(df):
    """Numbers repeated sides on a night: 0 for the first Whites 10-8, 1 for a second one, and so on.

    Rows are read in CSV order (the "Row" column). A new side starts when the colour and score
    change from the row before and that colour and score were already used that night, or when a
    name repeats within the side. Bonus 0-0 rows are left at 0."""
    side = pd.Series(0, index=df.index)
    if "Row" not in df.columns:
        return side
    real = df[~df["Bonus"]] if "Bonus" in df.columns else df
    for _, night in real.sort_values("Row").groupby("Date", sort=False):
        count, prev, names = {}, None, set()
        for idx, name, key in zip(night.index, night["Name"], zip(night["Team"], night["GF"], night["GA"])):
            if key != prev or name in names:
                count[key] = count.get(key, -1) + 1
                prev, names = key, set()
            names.add(name)
            side[idx] = count[key]
    return side


def load_aliases(path):
    """data/aliases.csv: Alias,Name. Returns {alias: name}; empty if the file is missing."""
    import csv
    from pathlib import Path
    if not Path(path).exists():
        return {}
    with open(path, newline="", encoding="utf-8-sig") as f:
        return {r["Alias"].strip(): r["Name"].strip() for r in csv.DictReader(f) if r.get("Alias", "").strip()}


def load_season(path, aliases=None):
    """Reads a season CSV (Name, Date, GF, GA, Team) and scores it.

    Website addition: `aliases` maps other names a regular has used to the one name shown on the
    site (data/aliases.csv). Ringer names (with *) are left alone. The CSVs keep the raw names."""
    df = pd.read_csv(path)
    df.columns = df.columns.str.strip()
    df = df[["Name", "Date", "GF", "GA", "Team"]]
    df = df.dropna(subset=["Name", "Date", "GF", "GA", "Team"])  # drops blank fixture rows
    df["Name"] = df["Name"].str.strip()
    df["Date"] = pd.to_datetime(df["Date"], dayfirst=True)
    df[["GF", "GA"]] = df[["GF", "GA"]].astype(int)
    df["Ringer"] = df["Name"].str.contains(r"\*", na=False)
    if aliases:
        df.loc[~df["Ringer"], "Name"] = df.loc[~df["Ringer"], "Name"].map(lambda n: aliases.get(n, n))
    df["Row"] = range(len(df))   # CSV order, so two games on one night stay in the order they were entered
    return score_games(df)


def split(games):
    """(league, ringers, played): league rows, ringer rows, and league rows without bonus 0-0s."""
    league = games[~games["Ringer"]]
    ringers = games[games["Ringer"]]
    played = league[~league["Bonus"]]
    return league, ringers, played


# ---------------------------------------------------------------------------
# League table and positions
# ---------------------------------------------------------------------------
def get_totals(league, n_gameweeks=None):
    """League table numbers, sorted by Pts then GD (same as LatchTable)."""
    if n_gameweeks is None:
        n_gameweeks = league["Gameweek"].nunique()
    t = league.groupby("Name").agg(
        MP=("Match", "size"), W=("W", "sum"), D=("D", "sum"), L=("L", "sum"),
        MW=("MW", "sum"), ML=("ML", "sum"), GF=("GF", "sum"), GA=("GA", "sum"),
        GD=("GD", "sum"), Pts=("GamePoints", "sum"),
    )
    t["Par%"] = (t["MP"] / n_gameweeks * 100).astype(int)
    t["W%"] = (t["W"] / t["MP"] * 100).astype(int)
    return t.sort_values(["Pts", "GD"], ascending=False, kind="mergesort")


def form_column(league, n=5):
    """Last n results per player, oldest first."""
    # Website addition: the notebooks leave the order of two games on one night undefined.
    # Here a 0-0 bonus row comes first (it isn't a real game), then the games in CSV order.
    df = league.assign(_real=~league["Bonus"]) if "Bonus" in league.columns else league.assign(_real=True)
    by = ["Date", "_real", "Row"] if "Row" in df.columns else ["Date", "_real"]
    last = df.sort_values(by, kind="mergesort").groupby("Name").tail(n)
    return last.groupby("Name")["Result"].agg(" ".join).rename("Form")


def league_table(league):
    table = get_totals(league).join(form_column(league)).reset_index()
    table.index = table.index + 1
    table.index.name = f"GW {int(league['Gameweek'].max())}"
    return table[["Name", "MP", "W", "D", "L", "MW", "ML", "GF", "GA", "GD", "Par%", "W%", "Pts", "Form"]]


def positions_at(league, gameweek):
    """League position of every player using only games up to and including `gameweek`."""
    totals = get_totals(league[league["Gameweek"] <= gameweek], gameweek)
    return pd.Series(range(1, len(totals) + 1), index=totals.index, name=f"GW{gameweek}")


def build_positions(league):
    """Players x gameweeks table of league positions (NaN before a player's first game)."""
    n_weeks = int(league["Gameweek"].max())
    return pd.concat([positions_at(league, gw) for gw in range(1, n_weeks + 1)], axis=1)


# ---------------------------------------------------------------------------
# Who plays with whom (Create_Stats section 1)
# ---------------------------------------------------------------------------
def player_combinations(league, min_games_together=MIN_GAMES_TOGETHER):
    """Every pair of teammates: games together and what % of each player's games that is."""
    games_played = league.groupby("Name").size()
    together, details = {}, {}
    for _, team in league.groupby("Match"):
        date = team["Date"].iloc[0].strftime("%d/%m/%Y")
        label = team["Team"].iloc[0]
        for pair in combinations(sorted(team["Name"]), 2):
            together[pair] = together.get(pair, 0) + 1
            details.setdefault(pair, []).append(f"{date}({label})")

    rows = [
        {
            "Player 1": p1, "Player 2": p2, "Games together": n,
            "% of P1 games": round(n / games_played[p1] * 100, 1),
            "% of P2 games": round(n / games_played[p2] * 100, 1),
            "Games": ", ".join(details[(p1, p2)]),
        }
        for (p1, p2), n in together.items() if n >= min_games_together
    ]
    cols = ["Player 1", "Player 2", "Games together", "% of P1 games", "% of P2 games", "Games"]
    pairs = pd.DataFrame(rows, columns=cols).sort_values(
        ["Games together", "Player 1", "Player 2"], ascending=[False, True, True]).reset_index(drop=True)
    pairs.index = pairs.index + 1
    return pairs


def most_least_frequent_partners(pairs):
    """For each player, the teammate they played with most and least often (as % of their games)."""
    long = pd.concat([
        pairs.rename(columns={"Player 1": "Player", "Player 2": "Partner", "% of P1 games": "%"}),
        pairs.rename(columns={"Player 2": "Player", "Player 1": "Partner", "% of P2 games": "%"}),
    ])[["Player", "Partner", "%"]]
    rows = []
    for player, grp in long.groupby("Player"):
        grp = grp.sort_values(["%", "Partner"], ascending=[False, True])
        most, least = grp.iloc[0], grp.iloc[-1]
        rows.append({"Player": player, "Most played with": most["Partner"], "Most %": most["%"],
                     "Least played with": least["Partner"], "Least %": least["%"]})
    out = pd.DataFrame(rows, columns=["Player", "Most played with", "Most %", "Least played with", "Least %"])
    return out.set_index("Player")


# ---------------------------------------------------------------------------
# Consecutive weeks (section 2)
# ---------------------------------------------------------------------------
def consecutive_weeks(league):
    """Best run of consecutive gameweeks played, the run still going now, and total weeks."""
    last_week = int(league["Gameweek"].max())
    rows = []
    for player, grp in league.groupby("Name"):
        weeks = set(grp["Gameweek"].astype(int))
        best = current = 0
        for gw in range(1, last_week + 1):
            current = current + 1 if gw in weeks else 0
            best = max(best, current)
        rows.append({"Player": player, "Best streak": best, "Current streak": current,
                     "Total weeks": len(weeks)})
    out = (pd.DataFrame(rows)
           .sort_values(["Best streak", "Total weeks"], ascending=False, kind="mergesort")
           .reset_index(drop=True))
    out.index = out.index + 1
    out.index.name = "Rank"
    return out


# ---------------------------------------------------------------------------
# Biggest table movers (section 3)
# ---------------------------------------------------------------------------
def table_movements(league, weeks_lookback=WEEKS_LOOKBACK):
    """None if there aren't enough gameweeks yet."""
    last_week = int(league["Gameweek"].max())
    then_week = last_week - weeks_lookback
    if then_week < 1:
        return None, then_week

    totals = get_totals(league)
    now = positions_at(league, last_week)
    then = positions_at(league, then_week)

    out = pd.DataFrame({"Now": now, "Then": then.reindex(now.index)})
    out["Move"] = out["Then"] - out["Now"]          # positive = moved up
    out["Change"] = out["Move"].map(
        lambda m: "New" if pd.isna(m) else ("=" if m == 0 else (f"↑{int(m)}" if m > 0 else f"↓{int(-m)}")))
    out["Pts"] = totals["Pts"]
    out["GD"] = totals["GD"]
    out["Then"] = out["Then"].astype("Int64")
    out = out.sort_values(["Move", "Now"], ascending=[False, True], na_position="last")
    out.index.name = "Player"
    return out.drop(columns="Move"), then_week


# ---------------------------------------------------------------------------
# Ringers (section 4)
# ---------------------------------------------------------------------------
def ringer_stats(ringers):
    if ringers.empty:
        return None
    t = ringers.groupby("Name").agg(
        Games=("Match", "size"), W=("W", "sum"), D=("D", "sum"), L=("L", "sum"),
        MW=("MW", "sum"), ML=("ML", "sum"), GF=("GF", "sum"), GA=("GA", "sum"),
        GD=("GD", "sum"), Pts=("GamePoints", "sum"),
    )
    t.loc["TOTALS"] = t.sum()
    int_cols = ["Games", "W", "D", "L", "MW", "ML", "GF", "GA", "GD"]
    t[int_cols] = t[int_cols].astype(int)
    t["Win%"] = (t["W"] / t["Games"] * 100).round(1)
    return t


# ---------------------------------------------------------------------------
# Win and loss streaks (section 5). A draw ends both kinds of streak.
# ---------------------------------------------------------------------------
def win_loss_streaks(played):
    rows = []
    for player, grp in played.sort_values("Date").groupby("Name"):
        best_win = worst_loss = win_run = loss_run = 0
        for w, l in zip(grp["W"], grp["L"]):
            win_run = win_run + 1 if w else 0
            loss_run = loss_run + 1 if l else 0
            best_win = max(best_win, win_run)
            worst_loss = max(worst_loss, loss_run)
        rows.append({"Player": player, "Best win streak": best_win, "Worst loss streak": worst_loss,
                     "Current win streak": win_run, "Current loss streak": loss_run,
                     "Margie wins": int(grp["MW"].sum()), "Margie losses": int(grp["ML"].sum())})
    return pd.DataFrame(rows).set_index("Player")


# ---------------------------------------------------------------------------
# Partnership records (section 6)
# ---------------------------------------------------------------------------
def partnership_records(played, min_games_together=MIN_GAMES_TOGETHER):
    rows = []
    for _, team in played.groupby("Match"):
        w, d, l = team["W"].iloc[0], team["D"].iloc[0], team["L"].iloc[0]
        for p1, p2 in combinations(sorted(team["Name"]), 2):
            rows.append({"Player 1": p1, "Player 2": p2, "W": w, "D": d, "L": l})
    if not rows:
        return pd.DataFrame(), pd.DataFrame()
    rec = pd.DataFrame(rows).groupby(["Player 1", "Player 2"]).sum()
    rec["Games"] = rec[["W", "D", "L"]].sum(axis=1)
    rec = rec[rec["Games"] >= min_games_together]
    rec["Win%"] = (rec["W"] / rec["Games"] * 100).round(1)
    rec["W-L-D"] = rec["W"].astype(str) + "-" + rec["L"].astype(str) + "-" + rec["D"].astype(str)
    rec = rec.reset_index()

    long = pd.concat([
        rec.rename(columns={"Player 1": "Player", "Player 2": "Partner"}),
        rec.rename(columns={"Player 2": "Player", "Player 1": "Partner"}),
    ])
    best_worst = []
    for player, grp in long.groupby("Player"):
        grp = grp.sort_values(["Win%", "Games", "Partner"], ascending=[False, False, True])
        best, worst = grp.iloc[0], grp.iloc[-1]
        best_worst.append({"Player": player,
                           "Best partner": best["Partner"], "Best W-L-D": best["W-L-D"], "Best Win%": best["Win%"],
                           "Worst partner": worst["Partner"], "Worst W-L-D": worst["W-L-D"], "Worst Win%": worst["Win%"]})
    cols = ["Player", "Best partner", "Best W-L-D", "Best Win%", "Worst partner", "Worst W-L-D", "Worst Win%"]
    return rec, pd.DataFrame(best_worst, columns=cols).set_index("Player")


# ---------------------------------------------------------------------------
# Website additions (not in the notebooks)
# ---------------------------------------------------------------------------
def form_sequence(league):
    """Every result per player in order (same order as form_column), for a chosen form length."""
    df = league.assign(_real=~league["Bonus"])
    by = ["Date", "_real", "Row"] if "Row" in df.columns else ["Date", "_real"]
    return df.sort_values(by, kind="mergesort").groupby("Name")["Result"].agg(list)


def game_list(games):
    """One row per game: Date, Gameweek, the two sides, scores, margin and total goals.
    0-0 bonus rows and NoGame* weeks are not games. Ringers count (a game is a game)."""
    real = games[~games["Bonus"] & ~games["Name"].str.startswith("NoGame")]
    sides = (real.groupby(["Date", "Team", "GF", "GA", "Side"], sort=True)
             .agg(Names=("Name", list), Gameweek=("Gameweek", "first")).reset_index())
    out, used = [], set()
    for i, s in sides.iterrows():
        if i in used:
            continue
        used.add(i)
        opp = sides[(sides["Date"] == s["Date"]) & (sides["Team"] != s["Team"]) &
                    (sides["GF"] == s["GA"]) & (sides["GA"] == s["GF"]) &
                    (sides["Side"] == s["Side"]) & ~sides.index.isin(used)]
        if opp.empty:
            continue  # scores that don't mirror: the data checks report these
        j = opp.index[0]
        used.add(j)
        o = sides.loc[j]
        # Winner first; for a draw, keep the order the teams appear in
        a, b = (s, o) if s["GF"] >= o["GF"] else (o, s)
        out.append({"Date": s["Date"], "Gameweek": s["Gameweek"],
                    "Team A": a["Team"], "A": int(a["GF"]), "Team B": b["Team"], "B": int(b["GF"]),
                    "A names": a["Names"], "B names": b["Names"],
                    "Margin": int(abs(a["GF"] - b["GF"])), "Total": int(a["GF"] + b["GF"])})
    return pd.DataFrame(out, columns=["Date", "Gameweek", "Team A", "A", "Team B", "B", "A names", "B names",
                                      "Margin", "Total"])


def season_summary(gl, margie=MARGIE):
    n = len(gl)
    draws = int((gl["Margin"] == 0).sum())
    margies = int((gl["Margin"] >= margie).sum())
    one_goal = int((gl["Margin"] == 1).sum())
    return {"Games": n, "Draws": draws, "Margies": margies, "One-goal games": one_goal,
            "Draw %": round(draws / n * 100, 1) if n else 0.0,
            "Margie %": round(margies / n * 100, 1) if n else 0.0,
            "Goals per game": round(gl["Total"].mean(), 1) if n else 0.0}


def colour_record(gl):
    """How often each team colour won: {team: wins}, plus draws."""
    rec = {}
    for _, g in gl.iterrows():
        for t in (g["Team A"], g["Team B"]):
            rec.setdefault(t, 0)
        if g["Margin"] == 0:
            rec["Draws"] = rec.get("Draws", 0) + 1
        else:
            rec[g["Team A"]] += 1
    return rec


def player_colours(played):
    """Each player's W-D-L in each team colour (0-0 bonus rows left out)."""
    t = played.groupby(["Name", "Team"]).agg(G=("W", "size"), W=("W", "sum"), D=("D", "sum"), L=("L", "sum"))
    return t


def head_to_head(played):
    """For each player and each regular opponent: games against and the player's W-D-L."""
    rows = []
    real = played  # league rows without bonus 0-0s
    for (date, team, gf, ga, n), side in real.groupby(["Date", "Team", "GF", "GA", "Side"]):
        opp = real[(real["Date"] == date) & (real["Team"] != team) & (real["GF"] == ga) & (real["GA"] == gf)
                   & (real["Side"] == n)]
        w, d, l = int(gf > ga), int(gf == ga), int(gf < ga)
        for p in side["Name"]:
            for o in opp["Name"]:
                rows.append({"Player": p, "Opponent": o, "W": w, "D": d, "L": l})
    if not rows:
        return pd.DataFrame(columns=["Player", "Opponent", "Games", "W", "D", "L", "Win%"])
    h = pd.DataFrame(rows).groupby(["Player", "Opponent"]).sum().reset_index()
    h["Games"] = h["W"] + h["D"] + h["L"]
    h["Win%"] = (h["W"] / h["Games"] * 100).round(1)
    return h


def all_time(season_leagues):
    """season_leagues: {season: league rows}. Career totals plus each season's finishing position."""
    totals = []
    finishes = {}
    for season, league in season_leagues.items():
        if league.empty:
            continue
        t = get_totals(league)
        totals.append(t[["MP", "W", "D", "L", "MW", "ML", "GF", "GA", "GD", "Pts"]].assign(Season=season))
        for pos, name in enumerate(t.index, start=1):
            finishes.setdefault(name, {})[season] = pos
    allt = pd.concat(totals).reset_index().rename(columns={"index": "Name"})
    agg = allt.groupby("Name").agg(Seasons=("Season", "nunique"), MP=("MP", "sum"), W=("W", "sum"), D=("D", "sum"),
                                   L=("L", "sum"), MW=("MW", "sum"), ML=("ML", "sum"), GF=("GF", "sum"),
                                   GA=("GA", "sum"), GD=("GD", "sum"), Pts=("Pts", "sum"))
    agg["W%"] = (agg["W"] / agg["MP"] * 100).astype(int)
    agg["Pts/game"] = (agg["Pts"] / agg["MP"]).round(2)
    return agg.sort_values(["Pts", "GD"], ascending=False, kind="mergesort"), finishes
