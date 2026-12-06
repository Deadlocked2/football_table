// POST /api/players { name } : add a new regular to data/players.csv.
import { backoff, readFile, writeFile } from "../../lib/github.js";
import { cleanName, parseAliases, parsePlayers, savedBy, UserError } from "../../lib/core.js";

export async function onRequestPost({ request, env, data }) {
  const body = await request.json().catch(() => ({}));
  const name = cleanName(String(body.name || "").replace(/\*+$/, ""));
  const aliasesFile = await readFile(env, "data/aliases.csv");
  const aliases = aliasesFile ? parseAliases(aliasesFile.text) : {};
  const aliasHit = Object.keys(aliases).find((a) => a.toLowerCase() === name.toLowerCase());
  if (aliasHit) throw new UserError(`${aliasHit} is already on the list as ${aliases[aliasHit]}.`, 409);
  for (let attempt = 0; attempt < 3; attempt++) {
    await backoff(attempt);
    const file = await readFile(env, "data/players.csv");
    const players = file ? parsePlayers(file.text) : [];
    const clash = players.find((p) => p.toLowerCase() === name.toLowerCase());
    if (clash) throw new UserError(`${clash} is already on the list.`, 409);
    const next = ["Name", ...players, name].join("\n") + "\n";
    const res = await writeFile(env, "data/players.csv", next, file ? file.sha : null,
      `Add player ${name}\n\nAdded on the website${savedBy(env, data.email)}`);
    if (res.ok) return Response.json({ ok: true, name, players: [...players, name] });
  }
  throw new UserError("The players list kept changing. Please try again.", 409);
}
