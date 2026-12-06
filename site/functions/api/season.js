// GET /api/season : everything the Enter results page needs for the current season, read fresh from GitHub.
// Only the current season can be changed from the website, so it is the only one served.
import { currentSeason, readFile } from "../../lib/github.js";
import { filledRows, parseAliases, parseCsv, parsePlayers, teamsOf, rowsOf } from "../../lib/core.js";

export async function onRequestGet({ env }) {
  const { seasons, current, newest, newestFile } = await currentSeason(env);
  const season = current;

  const [file, playersFile, aliasesFile] = await Promise.all([
    season === newest ? newestFile : readFile(env, `data/${season}_results.csv`),
    readFile(env, "data/players.csv"),
    readFile(env, "data/aliases.csv"),
  ]);
  const csv = parseCsv(file.text);
  const fixtureDates = [...new Set(rowsOf(csv).filter((r) => !r.name && r.date).map((r) => r.date))];

  return Response.json({
    seasons,
    current,
    season,
    sha: file.sha,
    teams: teamsOf(csv),
    rows: filledRows(csv),
    fixtureDates,
    players: playersFile ? parsePlayers(playersFile.text) : [],
    playersSha: playersFile ? playersFile.sha : null,
    aliases: aliasesFile ? parseAliases(aliasesFile.text) : {},
  });
}
