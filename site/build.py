"""
Builds the static website from the season CSVs.

    python site/build.py            # writes site/dist/

Cloudflare Pages runs this on every push. It:
  0. checks that league.py still gives the same numbers as the notebooks (check_against_notebooks.py),
  1. runs the data checks (checks.py); any error stops the build, so the old site stays live,
  2. works out the table, stats and bump chart for every season (league.py),
  3. writes plain HTML pages to site/dist/, plus the Enter results page from site/static/.
"""
import html
import json
import math
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

import checks
import league as lg

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DATA = ROOT / "data"
DIST = HERE / "dist"
STATIC = HERE / "static"

SITE_NAME = "TNF"

# Bump chart highlight colours, in fixed order (validated categorical palette)
HIGHLIGHT_COLOURS = ["#257de0", "#f47230", "#00b894", "#f2a600",
                     "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]


def e(x):
    return html.escape(str(x), quote=True)


def slug(name):
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return s or "player"


def fmt_pts(x):
    x = float(x)
    return f"{x:.1f}"


def season_ids():
    found = []
    for p in DATA.glob("S*_results.csv"):
        m = re.fullmatch(r"S(\d+)_results\.csv", p.name)
        if m:
            found.append(int(m.group(1)))
    return [f"S{n}" for n in sorted(found)]


def has_results(season):
    df = pd.read_csv(DATA / f"{season}_results.csv")
    return df.dropna(subset=["Name", "GF", "GA"]).shape[0] > 0


# ---------------------------------------------------------------------------
# Page shell
# ---------------------------------------------------------------------------
NAV = [("", "Table"), ("results/", "Results"), ("chart/", "Chart"),
       ("stats/", "Stats"), ("partners/", "Partners")]


def page(title, season, seasons, current, section, body, extra_head=""):
    nav = "".join(
        f'<a href="/{season.lower()}/{path}"{" aria-current=page" if path == section else ""}>{label}</a>'
        for path, label in NAV)
    nav += f'<a href="/all-time/"{" aria-current=page" if section == "all-time" else ""}>All-time</a>'
    options = "".join(
        f'<option value="{s.lower()}"{" selected" if s == season else ""}>Season {s[1:]}'
        f'{" (current)" if s == current else ""}</option>'
        for s in reversed(seasons))
    return f"""<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(title)} · {SITE_NAME}</title>
<link rel="stylesheet" href="/assets/style.css">
<script src="/assets/theme.js"></script>
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>⚽</text></svg>">
{extra_head}
</head>
<body>
<header class="site">
  <div class="ttx-strip" aria-hidden="true"><span class="ttx-page">P100</span> <span class="ttx-name">{SITE_NAME}</span> <span class="ttx-clock"></span></div>
  <div class="bar">
    <a class="brand" href="/">{SITE_NAME}</a>
    <button type="button" class="theme-toggle" id="theme-toggle" aria-pressed="false">Teletext</button>
    <label class="season-pick">
      <span class="sr">Season</span>
      <select id="season-select" data-section="{e(section)}">{options}</select>
    </label>
  </div>
  <nav class="tabs">{nav}</nav>
</header>
<main>
{body}
</main>
<footer>
  Built {datetime.now(timezone.utc).strftime("%d/%m/%Y %H:%M")} UTC from the season CSVs ·
  <a href="/enter/">Enter results</a>
</footer>
<script src="/assets/app.js"></script>
</body>
</html>
"""


def table_html(df, cols, cls="", index_label=None, index_values=None, raw_cols=(), caption=None, minor_cols=()):
    """Generic table. raw_cols hold pre-escaped HTML. minor_cols are hidden on phones (see style.css)."""
    head = ""
    if index_label is not None:
        head += f'<th class="idx">{e(index_label)}</th>'
    mc = lambda c: ' class="minor"' if c in minor_cols else ""
    head += "".join(f"<th{mc(c)}>{e(c)}</th>" for c in cols)
    rows = []
    for i, (_, r) in enumerate(df.iterrows()):
        cells = ""
        if index_label is not None:
            cells += f'<td class="idx">{e(index_values[i])}</td>'
        for c in cols:
            v = r[c]
            if c in raw_cols:
                cells += f"<td{mc(c)}>{v}</td>"
            else:
                if v is None or (isinstance(v, float) and math.isnan(v)) or v is pd.NA:
                    v = ""
                cells += f"<td{mc(c)}>{e(v)}</td>"
        rows.append(f"<tr>{cells}</tr>")
    cap = f"<caption>{e(caption)}</caption>" if caption else ""
    return (f'<div class="scroll"><table class="{cls}">{cap}<thead><tr>{head}</tr></thead>'
            f'<tbody>{"".join(rows)}</tbody></table></div>')


def player_link(season, name, links):
    if name in links:
        return f'<a href="/{season.lower()}/players/{links[name]}/">{e(name)}</a>'
    return e(name)


# ---------------------------------------------------------------------------
# Season pages
# ---------------------------------------------------------------------------
ALIASES = lg.load_aliases(DATA / "aliases.csv")


def build_season(season, seasons, current):
    games = lg.load_season(DATA / f"{season}_results.csv", ALIASES)
    league, ringers, played = lg.split(games)
    out = DIST / season.lower()
    out.mkdir(parents=True, exist_ok=True)
    pages = {}

    if league.empty:
        body = f"<h1>Season {season[1:]}</h1><p class=note>No results yet.</p>"
        for path, _ in NAV:
            pages[path] = page(f"Season {season[1:]}", season, seasons, current, path, body)
        return pages, {"season": season, "gameweeks": 0, "players": 0}

    gw = int(league["Gameweek"].max())
    table = lg.league_table(league)
    names = list(table["Name"])
    links = {}
    for n in names:
        s = slug(n)
        while s in links.values():
            s += "-x"
        links[n] = s
    last_date = games["Date"].max().strftime("%d/%m/%Y")
    title_bits = f"Season {season[1:]} · GW {gw} · last played {last_date}"

    # ---------------- League table ----------------
    t = table.copy()
    t["Player"] = [player_link(season, n, links) for n in t["Name"]]
    t["Pts"] = t["Pts"].map(fmt_pts)
    seqs = lg.form_sequence(league)
    t["Form"] = [f'<span class="form" data-results="{e(" ".join(seqs[n]))}">{e(f)}</span>'
                 for n, f in zip(t["Name"], t["Form"])]
    cols = ["Player", "MP", "W", "D", "L", "MW", "ML", "GF", "GA", "GD", "Par%", "W%", "Pts", "Form"]
    body = f"""
<div class="head-row">
  <h1>League table</h1>
  <button class="save-img" data-target="#league-table" data-name="{season.lower()}-gw{gw}-table">Save image</button>
</div>
<p class="sub">{e(title_bits)}</p>
<div class="table-opts note">
<label class="form-pick">Form: last <select id="form-length">
  <option>3</option><option selected>5</option><option>8</option><option>10</option><option value="all">all</option>
</select> results</label>
<label class="all-cols"><input type="checkbox" id="all-cols"> All columns</label>
</div>
<div id="league-table" data-title="{e(SITE_NAME)} · Season {season[1:]} · GW {gw}">
{table_html(t, cols, cls="league", index_label=f"GW {gw}", index_values=list(table.index), raw_cols=("Player", "Form"),
            minor_cols=("MW", "ML", "GF", "GA", "Par%", "W%"))}
</div>
<details class="rules"><summary>How points work</summary>
<p>Win by 7 or more ⏫ +1.5 · win 🔼 +1 · draw ➖ +0.5 · loss 🔽 −1 · lose by 7 or more ⏬ −1.5.
Sorted by Pts, then GD. Par% is games played as a share of gameweeks so far, W% is wins as a share of games played.
Form shows the last five results by default, oldest first. Change the number above the table. Ringers (names with *) are left out.
A 0–0 bonus row for playing both games on a double-header night counts as a draw.</p>
</details>"""
    pages[""] = page(f"Season {season[1:]} table", season, seasons, current, "", body)

    # ---------------- Results ----------------
    nights = []
    for date, night in games.sort_values("Date", ascending=False).groupby("Date", sort=False):
        blocks = []
        bonus_names = list(night.loc[night["Bonus"], "Name"])
        night = night[~night["Bonus"]].sort_values("Row")
        sides = {k: g for k, g in night.groupby(["Team", "GF", "GA", "Side"], sort=False)}
        used = set()
        for (team, gf, ga, n), g in sides.items():
            if (team, gf, ga, n) in used:
                continue
            if gf == 0 and ga == 0 and g["Name"].str.startswith("NoGame").all():
                blocks.append('<div class="game nogame">No game this week</div>')
                used.add((team, gf, ga, n))
                continue
            opp = next((k for k in sides if k not in used and k[0] != team and k[1] == ga and k[2] == gf
                        and k[3] == n), None)
            used.add((team, gf, ga, n))
            if opp:
                used.add(opp)
            left_names = ", ".join(player_link(season, n, links) for n in sorted(g["Name"]))
            right_names = ", ".join(player_link(season, n, links) for n in sorted(sides[opp]["Name"])) if opp else ""
            blocks.append(f"""<div class="game">
  <div class="side"><div class="team">{e(team)}</div><div class="names">{left_names}</div></div>
  <div class="score">{gf}<span>–</span>{ga}</div>
  <div class="side right"><div class="team">{e(opp[0]) if opp else "?"}</div><div class="names">{right_names}</div></div>
</div>""")
        if bonus_names:
            blocks.append(f'<div class="game bonus">0–0 bonus (played both games): '
                          f'{", ".join(player_link(season, n, links) for n in sorted(bonus_names))}</div>')
        gwk = night["Gameweek"].dropna()
        gw_label = f"GW {int(gwk.iloc[0])} · " if len(gwk) else ""
        nights.append(f'<section class="night"><h2>{gw_label}{date.strftime("%a %d %b %Y")}</h2>{"".join(blocks)}</section>')
    body = f"<h1>Results</h1><p class=sub>{e(title_bits)}</p>{''.join(nights)}"
    pages["results/"] = page(f"Season {season[1:]} results", season, seasons, current, "results/", body)

    # ---------------- Bump chart ----------------
    ranked = lg.build_positions(league)
    pages["chart/"] = page(f"Season {season[1:]} bump chart", season, seasons, current, "chart/",
                           chart_body(season, ranked, links, gw))

    # ---------------- Stats ----------------
    cw = lg.consecutive_weeks(league)
    cw["Player"] = [player_link(season, n, links) for n in cw["Player"]]
    cw_html = table_html(cw, ["Player", "Best streak", "Current streak", "Total weeks"],
                         index_label="#", index_values=list(cw.index), raw_cols=("Player",))

    wl = lg.win_loss_streaks(played).reset_index()
    wl = wl.sort_values(["Best win streak", "Player"], ascending=[False, True])
    wl["Player"] = [player_link(season, n, links) for n in wl["Player"]]
    wl_html = table_html(wl, ["Player", "Best win streak", "Worst loss streak", "Current win streak",
                              "Current loss streak", "Margie wins", "Margie losses"], raw_cols=("Player",))

    rs = lg.ringer_stats(ringers[~ringers["Name"].str.startswith("NoGame")])
    if rs is None:
        rs_html = "<p class=note>No ringers this season.</p>"
    else:
        rs = rs.reset_index().rename(columns={"index": "Name"})
        rs["Pts"] = rs["Pts"].map(fmt_pts)
        rs_html = table_html(rs, ["Name", "Games", "W", "D", "L", "MW", "ML", "GF", "GA", "GD", "Pts", "Win%"],
                             cls="ringers")
    extra = season_extras(season, games, played, links)
    body = f"""<h1>Stats</h1><p class=sub>{e(title_bits)}</p>
{extra}
<h2 id="streaks">Win and loss streaks</h2>
<p class=note>A draw ends both kinds of streak. 0–0 bonus rows are not counted.</p>{wl_html}
<h2 id="ringers">Ringers</h2><p class=note>Guests only, scored with the same rules.</p>{rs_html}
<h2 id="attendance">Consecutive weeks played</h2>{cw_html}"""
    pages["stats/"] = page(f"Season {season[1:]} stats", season, seasons, current, "stats/", body)

    # ---------------- Partnerships ----------------
    pairs_all = lg.player_combinations(played, min_games_together=1)
    rec_all, _ = lg.partnership_records(played, min_games_together=1)
    pages["partners/"] = page(f"Season {season[1:]} partnerships", season, seasons, current, "partners/",
                              partners_body(season, played, pairs_all, rec_all, links, title_bits))

    # ---------------- Player pages ----------------
    pairs_min = lg.player_combinations(played)
    freq = lg.most_least_frequent_partners(pairs_min) if len(pairs_min) else pd.DataFrame()
    _, best_worst = lg.partnership_records(played)
    streaks = lg.win_loss_streaks(played)
    h2h = lg.head_to_head(played)
    colours = lg.player_colours(played)
    attend = lg.consecutive_weeks(league).set_index("Player")
    table_by_name = table.rename_axis("Position").reset_index().set_index("Name")
    for name in names:
        pages[f"players/{links[name]}/"] = page(
            f"{name} · Season {season[1:]}", season, seasons, current, f"players/{links[name]}/",
            player_body(season, name, links, table_by_name, games, league, streaks, attend, freq,
                        best_worst, rec_all, gw, h2h, colours))

    info = {"season": season, "gameweeks": gw, "players": len(names), "last_played": last_date}
    return pages, info


def chart_body(season, ranked, links, gw):
    weeks = list(range(1, ranked.shape[1] + 1))
    n_players = len(ranked)
    latest = ranked.iloc[:, -1].sort_values()
    top = latest.index[:6].tolist()

    step_x, step_y = 30, 24
    left, top_pad, right = 36, 28, 150
    width = left + (len(weeks) - 1) * step_x + right
    height = top_pad + (n_players - 1) * step_y + 40

    def X(w): return left + (w - 1) * step_x
    def Y(p): return top_pad + (p - 1) * step_y

    grid = "".join(f'<line class="grid" x1="{left}" x2="{X(weeks[-1])}" y1="{Y(p)}" y2="{Y(p)}"/>'
                   f'<text class="axis" x="{left - 10}" y="{Y(p) + 4}" text-anchor="end">{p}</text>'
                   for p in range(1, n_players + 1))
    xlabels = "".join(f'<text class="axis" x="{X(w)}" y="{height - 12}" text-anchor="middle">{w}</text>'
                      for w in weeks if len(weeks) <= 20 or w % 2 == 1 or w == weeks[-1])
    lines = []
    for name, row in ranked.iterrows():
        segs, cur = [], []
        for w, p in zip(weeks, row.values):
            if pd.isna(p):
                if cur:
                    segs.append(cur)
                cur = []
            else:
                cur.append((X(w), Y(int(p)), w, int(p)))
        if cur:
            segs.append(cur)
        d = " ".join("M" + " L".join(f"{x},{y}" for x, y, _, _ in s) for s in segs)
        dots = "".join(f'<circle cx="{x}" cy="{y}" r="4"><title>{e(name)} · GW{w} · {p}</title></circle>'
                       for s in segs for x, y, w, p in s)
        last_p = int(row.dropna().iloc[-1])
        lines.append(f"""<g class="player" data-name="{e(name)}">
  <path class="hit" d="{d}"/><path class="line" d="{d}"/>{dots}
  <text class="label" x="{X(weeks[-1]) + 10}" y="{Y(last_p) + 4}">{last_p}. {e(name)}</text>
</g>""")
    svg = f"""<svg id="bump" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}"
 role="img" aria-label="League position by gameweek, Season {season[1:]}">
<rect class="bg" x="0" y="0" width="{width}" height="{height}"/>
<text class="axis" x="{left}" y="14">{SITE_NAME} · Season {season[1:]} · league position by gameweek</text>
{grid}{xlabels}{''.join(lines)}
</svg>"""
    chips = "".join(
        f'<button class="chip" data-name="{e(n)}" aria-pressed="false">{int(latest[n])}. {e(n)}</button>'
        for n in latest.index)
    data = json.dumps({"colours": HIGHLIGHT_COLOURS, "default": top}).replace("<", "\\u003c")
    return f"""
<div class="head-row">
  <h1>Bump chart</h1>
  <button class="save-img" data-target="#bump" data-name="{season.lower()}-gw{gw}-bumpchart">Save image</button>
</div>
<p class="sub">Season {season[1:]} · league position after each gameweek. Tap names to highlight (up to 8).
The top 6 are highlighted to start with.</p>
<div class="chips" id="chips">{chips}<button class="chip reset" id="chip-reset">Top 6</button><button class="chip reset" id="chip-clear">Clear</button></div>
<div class="scroll chart-wrap">{svg}</div>
<script id="bump-data" type="application/json">{data}</script>
<p class="note">Table view: every player's position each week is in the <a href="#positions">table below</a>.</p>
<h2 id="positions">Positions by gameweek</h2>
{positions_table(ranked, links, season)}"""


def positions_table(ranked, links, season):
    latest = ranked.iloc[:, -1].sort_values()
    df = ranked.loc[latest.index].reset_index().rename(columns={"index": "Player", "Name": "Player"})
    df = df.rename(columns={df.columns[0]: "Player"})
    df["Player"] = [player_link(season, n, links) for n in df["Player"]]
    cols = ["Player"] + [c for c in df.columns if c != "Player"]
    for c in cols[1:]:
        df[c] = df[c].map(lambda v: "" if pd.isna(v) else int(v))
    return table_html(df, cols, cls="positions", raw_cols=("Player",))


def partners_body(season, played, pairs_all, rec_all, links, title_bits):
    players = sorted(played["Name"].unique(), key=str.lower)
    games = {}
    for _, r in pairs_all.iterrows():
        games[(r["Player 1"], r["Player 2"])] = int(r["Games together"])
    winp = {}
    if len(rec_all):
        for _, r in rec_all.iterrows():
            winp[(r["Player 1"], r["Player 2"])] = (float(r["Win%"]), r["W-L-D"])

    def key(a, b):
        return (a, b) if (a, b) in games else (b, a)

    head = "".join(f'<th class="rot"><span>{e(p)}</span></th>' for p in players)
    rows = []
    for a in players:
        cells = []
        for b in players:
            if a == b:
                cells.append('<td class="self"></td>')
                continue
            k = key(a, b)
            n = games.get(k, 0)
            if not n:
                cells.append('<td class="none"></td>')
                continue
            wp, wld = winp.get(k, (0.0, ""))
            enough = n >= lg.MIN_GAMES_TOGETHER
            # Diverging shade around 50%: blue above, red below, grey in the middle
            shade = (wp - 50) / 50
            cls = "pos" if shade > 0 else "neg"
            alpha = min(abs(shade), 1) * (0.85 if enough else 0.25)
            cells.append(f'<td class="{cls}" style="--a:{alpha:.2f}" title="{e(a)} + {e(b)}: {n} games, '
                         f'W-L-D {wld}, win {wp:.0f}%"><b>{n}</b><i>{wp:.0f}%</i></td>')
        rows.append(f'<tr><th class="rowh">{player_link(season, a, links)}</th>{"".join(cells)}</tr>')
    grid = (f'<div class="scroll"><table class="grid-table"><thead><tr><th></th>{head}</tr></thead>'
            f'<tbody>{"".join(rows)}</tbody></table></div>')

    top = pairs_all.head(15).copy()
    top["Pair"] = [f"{player_link(season, a, links)} + {player_link(season, b, links)}"
                   for a, b in zip(top["Player 1"], top["Player 2"])]
    top["Record"] = [winp.get((a, b), (0, ""))[1] for a, b in zip(top["Player 1"], top["Player 2"])]
    top["Win%"] = [f'{winp.get((a, b), (0, ""))[0]:.1f}' for a, b in zip(top["Player 1"], top["Player 2"])]
    top_html = table_html(top, ["Pair", "Games together", "% of P1 games", "% of P2 games", "Record", "Win%"],
                          raw_cols=("Pair",))
    n_players = len(players)
    summary = (f"{n_players} players · {len(pairs_all)} of {n_players * (n_players - 1) // 2} possible pairs "
               f"have played together")
    return f"""<h1>Partnerships</h1><p class=sub>{e(title_bits)}</p>
<p class=note>{e(summary)}. 0–0 bonus rows are not counted.</p>
<h2>Games together and win rate together</h2>
<p class=note>Each square shows games together (bold) and win % together. Blue is a winning partnership,
red a losing one. Pairs with fewer than {lg.MIN_GAMES_TOGETHER} games are faded. Records are W-L-D.</p>
{grid}
<h2>Most frequent pairs</h2>{top_html}"""


def player_body(season, name, links, table_by_name, games, league, streaks, attend, freq,
                best_worst, rec_all, gw, h2h, colours):
    r = table_by_name.loc[name]
    pos = int(r["Position"])
    stats = [("Position", pos), ("Points", fmt_pts(r["Pts"])), ("Played", int(r["MP"])),
             ("W-D-L", f'{int(r["W"])}-{int(r["D"])}-{int(r["L"])}'), ("Margies", f'{int(r["MW"])} won · {int(r["ML"])} lost'),
             ("Goal difference", int(r["GD"])), ("Par%", int(r["Par%"])), ("W%", int(r["W%"]))]
    tiles = "".join(f'<div class="tile"><span>{e(k)}</span><b>{e(v)}</b></div>' for k, v in stats)

    facts = []
    if name in streaks.index:
        s = streaks.loc[name]
        facts += [("Best win streak", s["Best win streak"]), ("Current win streak", s["Current win streak"]),
                  ("Worst loss streak", s["Worst loss streak"]), ("Current loss streak", s["Current loss streak"])]
    if name in attend.index:
        a = attend.loc[name]
        facts += [("Best run of weeks played", a["Best streak"]), ("Current run of weeks played", a["Current streak"])]
    if len(freq) and name in freq.index:
        f = freq.loc[name]
        facts += [("Most played with", f'{f["Most played with"]} ({f["Most %"]}% of games)'),
                  ("Least played with", f'{f["Least played with"]} ({f["Least %"]}% of games)')]
    if len(best_worst) and name in best_worst.index:
        b = best_worst.loc[name]
        facts += [("Best partner", f'{b["Best partner"]} · W-L-D {b["Best W-L-D"]} · {b["Best Win%"]}%'),
                  ("Worst partner", f'{b["Worst partner"]} · W-L-D {b["Worst W-L-D"]} · {b["Worst Win%"]}%')]
    facts_html = "".join(f"<tr><th>{e(k)}</th><td>{e(v)}</td></tr>" for k, v in facts)

    # Game log, newest first
    mine = league[league["Name"] == name].sort_values("Date", ascending=False)
    log = []
    for _, g in mine.iterrows():
        mates = games[(games["Match"] == g["Match"]) & (games["Name"] != name)]["Name"]
        opp = games[(games["Date"] == g["Date"]) & (games["GF"] == g["GA"]) & (games["GA"] == g["GF"])
                    & (games["Team"] != g["Team"])]["Name"]
        note = "0–0 bonus" if g["Bonus"] else ""
        log.append({"Date": g["Date"].strftime("%d/%m/%Y"), "GW": int(g["Gameweek"]), "Team": g["Team"],
                    "Score": f'{g["GF"]}–{g["GA"]}', "Result": g["Result"], "Pts": fmt_pts(g["GamePoints"]),
                    "With": note or ", ".join(sorted(mates)), "Against": "" if note else ", ".join(sorted(opp))})
    log_df = pd.DataFrame(log)
    log_html = table_html(log_df, ["Date", "GW", "Team", "Score", "Result", "Pts", "With", "Against"], cls="log")

    # Every teammate's record
    if len(rec_all):
        mine_rec = rec_all[(rec_all["Player 1"] == name) | (rec_all["Player 2"] == name)].copy()
        mine_rec["Partner"] = [b if a == name else a for a, b in zip(mine_rec["Player 1"], mine_rec["Player 2"])]
        mine_rec = mine_rec.sort_values(["Games", "Win%"], ascending=False)
        mine_rec["Partner"] = [player_link(season, n, links) for n in mine_rec["Partner"]]
        mates_html = table_html(mine_rec, ["Partner", "Games", "W", "D", "L", "Win%"], raw_cols=("Partner",))
    else:
        mates_html = ""

    return f"""<p class="crumb"><a href="/{season.lower()}/">← Table</a></p>
<h1>{e(name)}</h1>
<p class="sub">Season {season[1:]} · GW {gw} · form <span class="form">{e(r["Form"])}</span></p>
<div class="tiles">{tiles}</div>
<h2>Streaks and partners</h2>
<p class=note>Streaks and partner stats leave out 0–0 bonus rows. Best and worst partner need {lg.MIN_GAMES_TOGETHER}+ games together.</p>
<div class="scroll"><table class="facts">{facts_html}</table></div>
<h2>Games</h2>{log_html}
<h2>Record with each teammate</h2>{mates_html}
<h2>Head to head</h2>
<p class=note>{e(name)}'s record when playing against each regular, most games first. 0–0 bonus rows are left out.</p>
{h2h_html(season, name, links, h2h)}
<h2>By team colour</h2>{colour_html(name, colours)}"""


def h2h_html(season, name, links, h2h):
    mine = h2h[h2h["Player"] == name].sort_values(["Games", "Win%"], ascending=False).copy()
    if mine.empty:
        return "<p class=note>No games yet.</p>"
    mine["Opponent"] = [player_link(season, n, links) for n in mine["Opponent"]]
    return table_html(mine, ["Opponent", "Games", "W", "D", "L", "Win%"], raw_cols=("Opponent",))


def colour_html(name, colours):
    if name not in colours.index.get_level_values(0):
        return "<p class=note>No games yet.</p>"
    c = colours.loc[name].reset_index()
    c["Win%"] = (c["W"] / c["G"] * 100).round(1)
    c = c.rename(columns={"G": "Games"})
    return table_html(c, ["Team", "Games", "W", "D", "L", "Win%"])


def season_extras(season, games, played, links):
    """Season summary, Whites v Colours and the notable games, for the Stats page."""
    gl = lg.game_list(games)
    if gl.empty:
        return ""
    sm = lg.season_summary(gl)
    tiles = "".join(f'<div class="tile"><span>{e(k)}</span><b>{e(v)}</b></div>' for k, v in [
        ("Games", sm["Games"]), ("Margies (won by 7+)", f'{sm["Margie %"]}%'), ("Draws", f'{sm["Draw %"]}%'),
        ("One-goal games", sm["One-goal games"]), ("Goals per game", f'{float(sm["Goals per game"]):.1f}')])
    summary = (f'<p class=note>{sm["Margies"]} of {sm["Games"]} games were margies and {sm["Draws"]} were draws. '
               f'Every game counts once, including double-header games; 0–0 bonus rows and cancelled weeks don\'t.</p>')

    cr = lg.colour_record(gl)
    teams = [k for k in cr if k != "Draws"]
    colour = " · ".join(f"<b>{e(t)}</b> {cr[t]} wins" for t in teams) + f" · {cr.get('Draws', 0)} draws"

    def game_rows(df):
        out = df.copy()
        out["Date"] = out["Date"].dt.strftime("%d/%m/%Y")
        out["GW"] = out["Gameweek"].map(lambda g: "" if pd.isna(g) else int(g))
        out["Score"] = [f"{a} {x}–{y} {b}" for a, x, y, b in zip(out["Team A"], out["A"], out["B"], out["Team B"])]
        out["Winners"] = [", ".join(player_link(season, n, links) for n in sorted(ns)) for ns in out["A names"]]
        out["Players"] = [f"<b>{e(ta)}</b>: " + ", ".join(player_link(season, n, links) for n in sorted(a)) +
                          f"<br><b>{e(tb)}</b>: " + ", ".join(player_link(season, n, links) for n in sorted(b))
                          for ta, a, tb, b in zip(out["Team A"], out["A names"], out["Team B"], out["B names"])]
        return out

    big = game_rows(gl.sort_values(["Margin", "Date"], ascending=[False, False]).head(1))
    high = game_rows(gl.sort_values(["Total", "Date"], ascending=[False, False]).head(5))
    close = game_rows(gl[gl["Margin"] <= 1].sort_values("Date", ascending=False))
    big_html = table_html(big, ["Date", "GW", "Score", "Margin", "Winners"], cls="games", raw_cols=("Winners",))
    high_html = table_html(high, ["Date", "GW", "Score", "Total", "Players"], cls="games", raw_cols=("Players",))
    close_html = (table_html(close, ["Date", "GW", "Score"], cls="games") if len(close)
                  else "<p class=note>None yet.</p>")
    return f"""<h2 id="summary">Season summary</h2>
<div class="tiles">{tiles}</div>{summary}
<h2 id="colours">Whites v Colours</h2><p>{colour}</p>
<p class=note>Each player's record in each colour is on their player page.</p>
<h2 id="biggest">Biggest win</h2>{big_html}
<h2 id="highest">Highest-scoring games</h2>{high_html}
<h2 id="closest">Closest games (draws and one-goal games, newest first)</h2>{close_html}"""


def all_time_body(seasons, current, season_leagues, slugs):
    agg, finishes = lg.all_time(season_leagues)
    done = [s for s in seasons if s != current and not season_leagues[s].empty]
    champs, spoons = {}, {}
    for s in done:
        order = sorted(((p, n) for n, f in finishes.items() for ss, p in f.items() if ss == s))
        champs.setdefault(order[0][1], []).append(s)
        spoons.setdefault(order[-1][1], []).append(s)
    t = agg.reset_index()
    t["Player"] = [e(n) for n in t["Name"]]
    t["Pts"] = t["Pts"].map(fmt_pts)
    t["Titles"] = [len(champs.get(n, [])) or "" for n in t["Name"]]
    t["Wooden Spoon"] = [len(spoons.get(n, [])) or "" for n in t["Name"]]
    for s in seasons:
        t[s] = [finishes.get(n, {}).get(s, "") for n in t["Name"]]
    cols = ["Player", "Seasons", "MP", "W", "D", "L", "MW", "ML", "GD", "W%", "Pts", "Pts/game", "Titles", "Wooden Spoon"]
    table = table_html(t, cols, cls="league alltime", index_label="#", index_values=list(range(1, len(t) + 1)),
                       raw_cols=("Player",))
    fin = table_html(t.sort_values("Name", key=lambda x: x.str.lower()), ["Player"] + seasons, cls="positions",
                     raw_cols=("Player",))
    roll = "".join(
        f"<tr><td>Season {s[1:]}</td><td>{e(next(n for n, f in finishes.items() if f.get(s) == 1))}</td>"
        f"<td>{e(next(n for n, f in finishes.items() if f.get(s) == max(x.get(s, 0) for x in finishes.values())))}</td></tr>"
        for s in reversed(done))
    return f"""<h1>All-time</h1>
<p class=sub>Every season combined ({e(seasons[0][1:])} to {e(seasons[-1][1:])}, including the current one). Ringers are left out.
Players are shown under their latest name.</p>
<div class="head-row"><span></span><button class="save-img" data-target="#alltime-table" data-name="all-time-table">Save image</button></div>
<div id="alltime-table" data-title="{e(SITE_NAME)} · All-time">{table}</div>
<p class=note>Sorted by total Pts, then GD. Titles and Wooden Spoons count finished seasons only.</p>
<h2>Winners and Wooden Spoons</h2>
<div class="scroll"><table><thead><tr><th>Season</th><th>Winner</th><th>Wooden Spoon</th></tr></thead><tbody>{roll}</tbody></table></div>
<h2>Finishing positions</h2>
<p class=note>Each player's league position at the end of each season (the current season is the position now).</p>
{fin}"""


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def run_function_tests():
    """Runs the Enter results tests (tests/functions.test.mjs) so a broken save function is never
    published. Needs Node. On Cloudflare (CF_PAGES is set) a missing Node is an error; on your own
    computer the tests are skipped with a note if Node isn't installed."""
    if "--skip-function-tests" in sys.argv:
        return
    node = shutil.which("node")
    if not node:
        if os.environ.get("CF_PAGES"):
            sys.exit("Node isn't available, so the Enter results tests couldn't run. The site was not published.")
        print("Note: Node isn't installed, so the Enter results tests were skipped (Cloudflare runs them).")
        return
    r = subprocess.run([node, str(HERE / "tests" / "functions.test.mjs")], cwd=HERE,
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        print(r.stdout[-4000:], r.stderr[-4000:])
        sys.exit("The Enter results tests failed. The site was not published.")
    print(r.stdout.strip().splitlines()[-1] if r.stdout.strip() else "Enter results tests passed")


def main():
    seasons = season_ids()
    if not seasons:
        sys.exit("No season CSVs found in data/")
    # The current season is the latest one with at least one result (a brand-new, empty season
    # created from the Enter results page becomes current once its first night is saved).
    current = next((s for s in reversed(seasons) if has_results(s)), seasons[-1])

    errors, warnings = checks.check_all(DATA, seasons)
    for w in warnings:
        print(f"WARNING {w['season']} line {w['line']}: {w['message']}")
    if errors:
        for err in errors:
            print(f"ERROR {err['season']} line {err['line']}: {err['message']}")
        sys.exit(f"\n{len(errors)} data error(s). Fix the CSV rows above; the site was not published.")

    if "--skip-notebook-check" not in sys.argv:
        import check_against_notebooks
        check_against_notebooks.main()   # exits with an error if the site and notebooks disagree

    run_function_tests()

    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir(parents=True)
    if STATIC.exists():
        shutil.copytree(STATIC, DIST, dirs_exist_ok=True)

    infos = []
    season_leagues = {}
    for season in seasons:
        season_leagues[season] = lg.split(lg.load_season(DATA / f"{season}_results.csv", ALIASES))[0]
        pages, info = build_season(season, seasons, current)
        infos.append(info)
        for path, content in pages.items():
            target = DIST / season.lower() / path / "index.html"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
        if season == current:
            (DIST / "index.html").write_text(pages[""], encoding="utf-8")

    (DIST / "all-time").mkdir(parents=True, exist_ok=True)
    (DIST / "all-time" / "index.html").write_text(
        page("All-time", current, seasons, current, "all-time", all_time_body(seasons, current, season_leagues, {})),
        encoding="utf-8")

    teams = {}
    for s in seasons:
        df = pd.read_csv(DATA / f"{s}_results.csv")
        found = [t for t in df["Team"].dropna().astype(str).str.strip().unique() if t]
        teams[s] = found[:2] if len(found) >= 2 else ["Whites", "Colours"]
    info = {
        "built": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "current": current,
        "seasons": infos,
        "teams": teams,
        "warnings": warnings,
    }
    (DIST / "build-info.json").write_text(json.dumps(info, indent=1, ensure_ascii=False), encoding="utf-8")
    n_pages = sum(1 for _ in DIST.rglob("index.html"))
    print(f"Built {n_pages} pages for {len(seasons)} seasons into {DIST}")


if __name__ == "__main__":
    main()
