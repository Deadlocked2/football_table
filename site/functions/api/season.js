// GET /api/season?season=S6 : everything the Enter results page needs, read fresh from GitHub.
import { listSeasons, readFile } from "../../lib/github.js";
import { filledRows, firstDate, parseAliases, parseCsv, parsePlayers, teamsOf, rowsOf, UserError } from "../../lib/core.js";

export async function onRequestGet({ request, env, data }) {
  const seasons = await listSeasons(env);
  if (!seasons.length) throw new UserError("No season files found in data/.", 500);
  // The current season is the newest one that has started. A season started early (its first
  // game is still in the future) only becomes current on its first date.
  const newest = seasons[seasons.length - 1];
  const newestFile = await readFile(env, `data/${newest}_results.csv`);
  const newestStart = newestFile ? firstDate(parseCsv(newestFile.text)) : null;
  const soon = new Date(Date.now() + 36 * 3600 * 1000);
  const current = seasons.length > 1 && newestStart && newestStart > soon ? seasons[seasons.length - 2] : newest;

  const asked = new URL(request.url).searchParams.get("season");
  const season = asked && seasons.includes(asked) ? asked : current;

  const [file, playersFile, aliasesFile] = await Promise.all([
    season === newest ? newestFile : readFile(env, `data/${season}_results.csv`),
    readFile(env, "data/players.csv"),
    readFile(env, "data/aliases.csv"),
  ]);
  const csv = parseCsv(file.text);
  const fixtureDates = [...new Set(rowsOf(csv).filter((r) => !r.name && r.date).map((r) => r.date))];

  return Response.json({
    email: data.email,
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
