// Minimal GitHub contents API client for the Pages Functions.
// The token lives only in the Cloudflare secret GITHUB_TOKEN and is never sent to the browser.
import { firstDate, parseCsv, UserError } from "./core.js";

function cfg(env) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) {
    throw new UserError("The site isn't set up yet: GITHUB_TOKEN and GITHUB_REPO are missing.", 500);
  }
  return { repo: env.GITHUB_REPO, branch: env.GITHUB_BRANCH || "main", token: env.GITHUB_TOKEN };
}

async function gh(env, path, init = {}) {
  const { token } = cfg(env);
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "tnf-league-site",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  return res;
}

const b64decode = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\n/g, "")), (c) => c.charCodeAt(0)));
const b64encode = (s) => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

/** Waits between retries after a clash, so GitHub's reads can catch up with a write. */
export const backoff = (attempt) => new Promise((r) => setTimeout(r, [0, 300, 1000][attempt] ?? 1000));

/** Returns { text, sha } or null if the file doesn't exist. */
export async function readFile(env, path) {
  const { repo, branch } = cfg(env);
  const res = await gh(env, `/repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new UserError(`GitHub said ${res.status} when reading ${path}.`, 502);
  const j = await res.json();
  return { text: b64decode(j.content), sha: j.sha };
}

/**
 * The current season: the newest one that has started. A season started early (its first game
 * is still in the future) only becomes current on its first date. Only the current season can be
 * changed from the website; older seasons are edited in git.
 * Returns { seasons, current, newest, newestFile }.
 */
export async function currentSeason(env) {
  const seasons = await listSeasons(env);
  if (!seasons.length) throw new UserError("No season files found in data/.", 500);
  const newest = seasons[seasons.length - 1];
  const newestFile = await readFile(env, `data/${newest}_results.csv`);
  const newestStart = newestFile ? firstDate(parseCsv(newestFile.text)) : null;
  const soon = new Date(Date.now() + 36 * 3600 * 1000);
  const current = seasons.length > 1 && newestStart && newestStart > soon ? seasons[seasons.length - 2] : newest;
  return { seasons, current, newest, newestFile };
}

/** Lists the season files: ["S1", "S2", ...] in order. */
export async function listSeasons(env) {
  const { repo, branch } = cfg(env);
  const res = await gh(env, `/repos/${repo}/contents/data?ref=${encodeURIComponent(branch)}`);
  if (!res.ok) throw new UserError(`GitHub said ${res.status} when listing data/.`, 502);
  const items = await res.json();
  return items
    .map((i) => /^S(\d+)_results\.csv$/.exec(i.name))
    .filter(Boolean)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b)
    .map((n) => `S${n}`);
}

/**
 * Writes a file. Pass the sha the change was based on (null to create a new file).
 * Returns { ok: true, commit } or { ok: false, conflict: true } if the file changed meanwhile.
 */
// The only files the website may change. Everything else in the repo (including the site's own code)
// is refused here, whatever a function asks for.
const WRITABLE = /^data\/(S\d{1,3}_results|players|aliases)\.csv$/;

export async function writeFile(env, path, text, sha, message) {
  if (!WRITABLE.test(path)) throw new UserError(`The website can't change ${path}.`, 500);
  const { repo, branch } = cfg(env);
  const body = { message, content: b64encode(text), branch };
  if (sha) body.sha = sha;
  const res = await gh(env, `/repos/${repo}/contents/${path}`, { method: "PUT", body: JSON.stringify(body) });
  if (res.status === 409 || res.status === 422) {
    // 409: sha doesn't match (someone saved in between). 422: file already exists when creating.
    return { ok: false, conflict: true, status: res.status };
  }
  if (!res.ok) throw new UserError(`GitHub said ${res.status} when saving ${path}.`, 502);
  const j = await res.json();
  return { ok: true, commit: j.commit?.html_url, sha: j.content?.sha };
}
