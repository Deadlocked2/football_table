// POST /api/save : write one night's results to the season CSV.
//
// Body: { season, baseSha, baseNight, replace, entry }  (entry: see validateNight in lib/core.js)
//   baseSha   : the CSV version the page loaded
//   baseNight : the CSV lines for that date as the page saw them (to detect a clash)
//   replace   : true once the organiser has agreed to replace an existing night
import { readFile, writeFile, listSeasons } from "../../lib/github.js";
import { applyNight, nightLines, parseAliases, parseCsv, parsePlayers, sameLines, serialise, teamsOf, validateNight, UserError } from "../../lib/core.js";

export async function onRequestPost({ request, env, data }) {
  const body = await request.json().catch(() => { throw new UserError("Couldn't read the request."); });
  const season = String(body.season || "");
  if (!/^S\d{1,3}$/.test(season)) throw new UserError("Unknown season.");
  const seasons = await listSeasons(env);
  if (!seasons.includes(season)) throw new UserError("Unknown season.");
  const path = `data/${season}_results.csv`;

  const playersFile = await readFile(env, "data/players.csv");
  const players = playersFile ? parsePlayers(playersFile.text) : [];
  const aliasesFile = await readFile(env, "data/aliases.csv");
  const aliases = aliasesFile ? parseAliases(aliasesFile.text) : {};

  for (let attempt = 0; attempt < 3; attempt++) {
    const file = await readFile(env, path);
    const csv = parseCsv(file.text);
    const { date, lines } = validateNight(body.entry, { players, aliases, teams: teamsOf(csv) });
    const existing = nightLines(csv, date);

    // Someone changed the file since the page loaded it. That's fine if this night is untouched.
    if (file.sha !== body.baseSha && !sameLines(existing, body.baseNight)) {
      throw new UserError("Someone else just changed this night. Their version is shown below; check it before saving again.",
        409, { code: "changed", current: existing, sha: file.sha });
    }
    if (sameLines(existing, lines)) {
      return Response.json({ ok: true, unchanged: true, date, lines });
    }
    if (existing.length && !body.replace) {
      throw new UserError(`${date} already has results. Tick "Replace" to overwrite them.`, 409,
        { code: "exists", current: existing, sha: file.sha });
    }

    const who = data.email.split("@")[0];
    const verb = existing.length ? "Update" : "Add";
    const games = body.entry.games || [{ sides: body.entry.sides }];
    const scores = games.map(({ sides: [a, b] }) => `${a.team} ${a.score}-${b.score} ${b.team}`).join("; ");
    const message = `${verb} ${season} results ${date}: ${scores}\n\nEntered on the website by ${who}`;
    const res = await writeFile(env, path, serialise(applyNight(csv, date, lines)), file.sha, message);
    if (res.ok) return Response.json({ ok: true, date, lines, commit: res.commit, sha: res.sha });
    // GitHub refused because the file changed between our read and write: read again and retry.
  }
  throw new UserError("The file kept changing while saving. Please reload and try again.", 409, { code: "busy" });
}
