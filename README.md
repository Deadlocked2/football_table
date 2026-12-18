# TNF league table

Jupyter notebooks that turn our weekly 5-a-side results into a league table, player stats and a week-by-week position chart.

We play every Thursday night: two teams of five, Whites v Colours (DARKS v BLANCOS in seasons 1 to 3). Everyone who plays scores points for their own team's result, so the table ranks **players**, not teams. A season runs for roughly 38 to 40 weeks, and a new one starts straight after.

## Website

The `site/` folder builds a website from the same CSVs: the league table, results, bump chart, stats and partnerships for every season, plus an **Enter results** page for organisers. It's live at <https://tnf-latch.pages.dev>. It uses the same scoring rules as the notebooks. Every build checks its numbers against the notebooks for all seasons and won't publish if they disagree. See [site/SETUP.md](site/SETUP.md) for how it's hosted on Cloudflare and how to set it up.

`data/players.csv` lists the regular players. It fills the name dropdowns on the Enter results page. `data/aliases.csv` lists other names a regular has used (for example Gazprom, an older name for Wilf), so the website shows each person under one name: the name they used most recently. The season CSVs keep the names as entered, and the notebooks don't use either file.

## Points

Each player gets points for every game they play, based on their team's goal difference (GD):

| Result | Rule | Points | Form symbol |
|---|---|---|---|
| Margie win | win by 7 or more | +1.5 | ⏫ |
| Win | win by 1 to 6 | +1 | 🔼 |
| Draw | level | +0.5 | ➖ |
| Loss | lose by 1 to 6 | -1 | 🔽 |
| Heavy loss | lose by 7 or more | -1.5 | ⏬ |

- The table is sorted by **Pts**, then **GD**.
- **MW / ML** count margie wins and heavy losses.
- **Par%** is games played as a share of the gameweeks so far. **W%** is wins as a share of games played.
- **Form** shows the last five results, oldest first.

### Ringers

A guest player is marked with `*` at the end of their name (for example `Timo*`). Ringers are left out of the league table and all player stats. They get their own section in Create_Stats.

### Double-header bonus

On a night when two games are played, a player who plays both can be given an extra row with a **0-0 score**. That counts as a draw (+0.5) and is a deliberate bonus for playing twice. It counts in the league table, but Create_Stats treats it as "not a real game", so it is left out of pairings, partnership records and win/loss streaks.

### Cancelled weeks

A week that didn't happen can be filled with `NoGame*` rows. The `*` makes them ringers, so they don't count.

## Folder layout

```
football_table/
├── code/
│   ├── LatchTable.ipynb     league table -> outputs/<season>/table.png
│   ├── Create_Stats.ipynb   player stats and bump charts -> outputs/<season>/bumpchart.*
│   └── Print_dates.ipynb    prints blank fixture dates to paste into a season CSV
├── data/
│   ├── S1_results.csv ... S6_results.csv   one file per season
│   ├── players.csv          regular players, for the website's name dropdowns
│   └── aliases.csv          other names a regular has used -> the name the website shows
├── outputs/                 images, charts and CSVs the notebooks produce
│   └── S5/, S6/ ...         one folder per season, made on the first run
├── site/                    the website (see site/SETUP.md)
├── archive/                 old notebooks kept for reference (not maintained)
├── requirements.txt
└── README.md
```

## Data format

One CSV per season in `data/`, named `S<n>_results.csv`, with one row **per player per game**:

| Column | Example | Notes |
|---|---|---|
| Name | `Helmet` | Ringers end with `*` |
| Date | `26/11/2026` | dd/mm/yyyy |
| GF | `18` | goals for this player's team |
| GA | `21` | goals against this player's team |
| Team | `Whites` | |

A normal week is 10 rows: 5 per team. Rows that have a date but no name or score are allowed. They are blank fixtures for future weeks, and the notebooks skip them.

## How to run

1. Install Python 3.10 or newer, then the packages:
   ```
   pip install -r requirements.txt
   ```
   `dataframe_image` (used to save the table as a PNG) needs Google Chrome or Chromium installed.
2. Start Jupyter from the repo folder and open the `code/` folder:
   ```
   jupyter notebook
   ```
   The notebooks use relative paths (`../data/`, `../outputs/`), so they must be run from inside `code/`.

### Weekly routine

1. Add the week's results to the current season CSV (fill in a blank fixture block, or add 10 rows).
2. **LatchTable.ipynb**: set `season = "S6_results"` (or the current season) near the bottom of the cell and run it. It saves the table to `outputs/<season>/table.png` (for example `outputs/S6/table.png`).
3. **Create_Stats.ipynb**: set `SEASON` in the first code cell and run all cells. It shows:
   - who plays with whom (pairings, matrix, most and least frequent partners)
   - consecutive weeks played
   - biggest table movers over the last 4 weeks
   - ringer stats
   - win and loss streaks
   - best and worst partnership records
   - bump charts of league position by gameweek, saved to `outputs/<season>/` as `bumpchart.png`, `bumpchart.csv` and `bumpchart_t.csv`

   Settings in the first cell: `MIN_GAMES_TOGETHER`, `WEEKS_LOOKBACK` and `MARGIE` (keep this at 7 to match the table).
4. **Print_dates.ipynb** (start of a season): prints each game date ten times (one per player) for the next 52 weeks, starting a week from today. Paste the output into the Date column of a new season CSV as the fixture template. Run it on a match day so the dates land on Thursdays.

## Archive

`archive/bumpchart.ipynb` is the original bump chart notebook. It no longer runs on its own; Create_Stats replaces it. The old `CombinedAnalysis.ipynb` was removed and is still in the git history.
