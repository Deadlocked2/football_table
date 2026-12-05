// POST /api/new-season { firstDate: "dd/mm/yyyy" } : create the next season's CSV with 52 weeks of blank fixtures.
import { listSeasons, writeFile } from "../../lib/github.js";
import { newSeasonCsv, UserError } from "../../lib/core.js";

export async function onRequestPost({ request, env, data }) {
  const body = await request.json().catch(() => ({}));
  const seasons = await listSeasons(env);
  const next = `S${Number((seasons[seasons.length - 1] || "S0").slice(1)) + 1}`;
  if (body.expected && body.expected !== next) {
    throw new UserError(`The next season is ${next}, not ${body.expected}. Reload the page.`, 409);
  }
  const text = newSeasonCsv(body.firstDate);
  const res = await writeFile(env, `data/${next}_results.csv`, text, null,
    `Start ${next} (first game ${body.firstDate})\n\nStarted on the website by ${data.email.split("@")[0]}`);
  if (!res.ok) throw new UserError(`${next} already exists.`, 409);
  return Response.json({ ok: true, season: next, commit: res.commit });
}
