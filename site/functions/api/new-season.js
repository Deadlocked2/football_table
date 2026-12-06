// POST /api/new-season { firstDate: "dd/mm/yyyy" } : create the next season's CSV with 52 weeks of blank fixtures.
import { listSeasons, readFile, writeFile } from "../../lib/github.js";
import { filledRows, fmtDate, newSeasonCsv, parseCsv, parseDate, savedBy, UserError } from "../../lib/core.js";

export async function onRequestPost({ request, env, data }) {
  const body = await request.json().catch(() => ({}));
  const seasons = await listSeasons(env);
  const next = `S${Number((seasons[seasons.length - 1] || "S0").slice(1)) + 1}`;
  if (body.expected && body.expected !== next) {
    throw new UserError(`The next season is ${next}, not ${body.expected}. Reload the page.`, 409);
  }
  const text = newSeasonCsv(body.firstDate);
  // The new season must start after the last result of the season before it
  const last = seasons.length ? await readFile(env, `data/${seasons[seasons.length - 1]}_results.csv`) : null;
  if (last) {
    const dates = filledRows(parseCsv(last.text)).map((r) => parseDate(r.date)).filter(Boolean);
    const lastResult = dates.length ? new Date(Math.max(...dates)) : null;
    if (lastResult && parseDate(body.firstDate) <= lastResult) {
      throw new UserError(`The first game must be after ${seasons[seasons.length - 1]}'s last result (${fmtDate(lastResult)}).`);
    }
  }
  const res = await writeFile(env, `data/${next}_results.csv`, text, null,
    `Start ${next} (first game ${body.firstDate})\n\nStarted on the website${savedBy(env, data.email)}`);
  if (!res.ok) throw new UserError(`${next} already exists.`, 409);
  return Response.json({ ok: true, season: next, commit: res.commit });
}
