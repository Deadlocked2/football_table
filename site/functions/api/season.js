// GET /api/season?season=S6 : everything the Enter results page needs, read fresh from GitHub.
import { listSeasons, readFile } from "../../lib/github.js";
import { filledRows, parseAliases, parseCsv, parsePlayers, teamsOf, rowsOf, UserError } from "../../lib/core.js";

export async function onRequestGet({ request, env, data }) {
  const seasons = await listSeasons(env);
  if (!seasons.length) throw new UserError("No season files found in data/.", 500);
  const asked = new URL(request.url).searchParams.get("season");
  const season = asked && seasons.includes(asked) ? asked : seasons[seasons.length - 1];

  const [file, playersFile, aliasesFile] = await Promise.all([
    readFile(env, `data/${season}_results.csv`),
    readFile(env, "data/players.csv"),
    readFile(env, "data/aliases.csv"),
  ]);
  const csv = parseCsv(file.text);
  const fixtureDates = [...new Set(rowsOf(csv).filter((r) => !r.name && r.date).map((r) => r.date))];

  return Response.json({
    email: data.email,
    seasons,
    current: seasons[seasons.length - 1],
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
