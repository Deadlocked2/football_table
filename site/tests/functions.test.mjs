// End-to-end test of the Enter results functions, with GitHub and Cloudflare Access faked in memory.
//
//   node site/tests/functions.test.mjs
//
// The main check replays real nights from the season CSVs through the save function: each night is
// removed from the file, entered again as an organiser would, and the file must come back byte for byte.
import { readFileSync, readdirSync } from "node:fs";
import { createHash, webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

import { onRequest as middleware } from "../functions/api/_middleware.js";
import { onRequestGet as getSeason } from "../functions/api/season.js";
import { onRequestPost as save } from "../functions/api/save.js";
import { onRequestPost as addPlayer } from "../functions/api/players.js";
import { onRequestPost as newSeason } from "../functions/api/new-season.js";
import { fields, parseCsv } from "../lib/core.js";
import { writeFile } from "../lib/github.js";

// Pretend today is Friday 11/12/2026, so 10/12/2026 is the latest night and 17/12 is in the future.
const RealDate = Date;
const FAKE_NOW = RealDate.UTC(2026, 11, 11, 12);
globalThis.Date = class extends RealDate {
  constructor(...a) { super(...(a.length ? a : [FAKE_NOW])); }
  static now() { return FAKE_NOW; }
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, "..", "..", "data");
const subtle = webcrypto.subtle;
const TEAM = "tnf.cloudflareaccess.com";
const AUD = "test-aud-123";
const REPO = "owner/football_table";

// ---------------- fake GitHub ----------------
const files = new Map();
const sha = (t) => createHash("sha1").update(t).digest("hex");
for (const f of readdirSync(DATA).filter((f) => f.endsWith(".csv"))) {
  files.set(`data/${f}`, readFileSync(path.join(DATA, f), "utf8").replace(/\r\n/g, "\n"));
}
const commits = [];

// ---------------- fake Access ----------------
const { publicKey, privateKey } = await subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await subtle.exportKey("jwk", publicKey)), kid: "k1", alg: "RS256", use: "sig" };
const b64url = (buf) => Buffer.from(buf).toString("base64url");
async function token(claims = {}) {
  const h = b64url(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
  const p = b64url(JSON.stringify({ aud: [AUD], email: "organiser@example.com", iss: `https://${TEAM}`,
    exp: Math.floor(Date.now() / 1000) + 3600, ...claims }));
  const sig = await subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(sig)}`;
}

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  if (u.host === TEAM && u.pathname === "/cdn-cgi/access/certs") return Response.json({ keys: [jwk] });
  assert.equal(u.host, "api.github.com");
  assert.match(init.headers.Authorization, /^Bearer test-token$/);
  const m = /^\/repos\/owner\/football_table\/contents\/(.+)$/.exec(u.pathname);
  assert.ok(m, `unexpected GitHub call ${u.pathname}`);
  const p = decodeURIComponent(m[1]);
  if (!init.method || init.method === "GET") {
    if (p === "data") return Response.json([...files.keys()].filter((k) => k.startsWith("data/")).map((k) => ({ name: k.slice(5) })));
    if (!files.has(p)) return new Response("{}", { status: 404 });
    const t = files.get(p);
    return Response.json({ content: Buffer.from(t).toString("base64").replace(/(.{60})/g, "$1\n"), sha: sha(t) });
  }
  if (init.method === "PUT") {
    const body = JSON.parse(init.body);
    if (files.has(p) && body.sha !== sha(files.get(p))) return new Response("{}", { status: 409 });
    if (!files.has(p) && body.sha) return new Response("{}", { status: 409 });
    if (files.has(p) && !body.sha) return new Response("{}", { status: 422 });
    const t = Buffer.from(body.content, "base64").toString("utf8");
    files.set(p, t);
    commits.push({ path: p, message: body.message });
    return Response.json({ commit: { html_url: `https://github.com/${REPO}/commit/${commits.length}` }, content: { sha: sha(t) } });
  }
  throw new Error("unexpected");
};

const env = { GITHUB_TOKEN: "test-token", GITHUB_REPO: REPO, GITHUB_BRANCH: "main", ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };

async function call(handler, { method = "GET", url = "https://tnf-latch.pages.dev/api/x", body, jwt, origin, envOver, contentType } = {}) {
  const headers = new Headers();
  if (jwt !== null) headers.set("Cf-Access-Jwt-Assertion", jwt ?? (await token()));
  if (body !== undefined) headers.set("Content-Type", contentType ?? "application/json");
  // Browsers send Origin on every POST from the page; tests pass origin: null to leave it out.
  const o = origin === undefined && method !== "GET" ? new URL(url).origin : origin;
  if (o) headers.set("Origin", o);
  const request = new Request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const ctx = { request, env: { ...env, ...envOver }, data: {} };
  ctx.next = () => handler(ctx);
  const res = await middleware(ctx);
  return { status: res.status, json: await res.json() };
}

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n     ${e.message}`); process.exitCode = 1; }
}

// Turns a night's CSV lines into what an organiser would enter on the page:
// sides paired into games by mirrored scores, and 0-0 rows for double-header players as the bonus.
function entryFromLines(lines) {
  const rows = lines.map(fields);
  const isBonus = (f) => f[2] === "0" && f[3] === "0" && rows.some((o) => o !== f && o[0] === f[0] && !(o[2] === "0" && o[3] === "0"));
  const sides = [];
  let bonus = false;
  for (const f of rows) {
    if (isBonus(f)) { bonus = true; continue; }
    const [name, , gf, ga, team] = f;
    let s = sides.find((x) => x.team === team && x.gf === gf && x.ga === ga);
    if (!s) sides.push((s = { team, gf, ga, players: [] }));
    s.players.push({ name: name.replace(/\*$/, ""), guest: name.endsWith("*") });
  }
  const games = [], used = new Set();
  let paired = true;
  sides.forEach((s, i) => {
    if (used.has(i)) return;
    used.add(i);
    const j = sides.findIndex((o, k) => !used.has(k) && o.team !== s.team && o.gf === s.ga && o.ga === s.gf);
    if (j === -1) { paired = false; return; }
    used.add(j);
    games.push({ sides: [s, sides[j]].map((x) => ({ team: x.team, score: Number(x.gf), players: x.players })) });
  });
  return {
    paired,
    entry: {
      date: rows[0][1],
      notFive: sides.some((s) => s.players.length !== 5),
      bonus,
      games,
    },
  };
}

// ---------------- tests ----------------
await test("signed-out request is refused", async () => {
  const r = await call(getSeason, { jwt: null });
  assert.equal(r.status, 401);
});
await test("token for a different Access app is refused", async () => {
  const r = await call(getSeason, { jwt: await token({ aud: ["other"] }) });
  assert.equal(r.status, 401);
});
await test("expired token is refused", async () => {
  const r = await call(getSeason, { jwt: await token({ exp: 1000 }) });
  assert.equal(r.status, 401);
});
await test("tampered token is refused", async () => {
  const t = await token();
  const [h, , s] = t.split(".");
  const forged = `${h}.${b64url(JSON.stringify({ aud: [AUD], email: "evil@example.com", iss: `https://${TEAM}`, exp: 9e9 }))}.${s}`;
  assert.equal((await call(getSeason, { jwt: forged })).status, 401);
});
await test("missing Access settings fail closed", async () => {
  assert.equal((await call(getSeason, { envOver: { ACCESS_AUD: "" } })).status, 500);
});
await test("optional ALLOWED_EMAILS list is enforced", async () => {
  assert.equal((await call(getSeason, { envOver: { ALLOWED_EMAILS: "someone@else.com" } })).status, 403);
});
await test("cross-site POST is refused", async () => {
  const r = await call(save, { method: "POST", body: {}, origin: "https://evil.example" });
  assert.equal(r.status, 403);
  assert.equal((await call(save, { method: "POST", body: {}, origin: null })).status, 403, "no Origin");
  assert.equal((await call(save, { method: "POST", body: {}, contentType: "text/plain; application/json" })).status, 415);
});
await test("tokens without an expiry or issuer are refused", async () => {
  assert.equal((await call(getSeason, { jwt: await token({ exp: undefined }) })).status, 401);
  assert.equal((await call(getSeason, { jwt: await token({ iss: undefined }) })).status, 401);
});
await test("the functions can only write the data CSVs", async () => {
  for (const p of ["site/functions/api/save.js", ".github/workflows/x.yml", "data/../site/build.py", "data/notes.txt"]) {
    await assert.rejects(writeFile(env, p, "x", null, "x"), /can't change/, p);
  }
});

let s6;
await test("season data loads", async () => {
  const r = await call(getSeason);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  s6 = r.json;
  assert.equal(s6.season, s6.current);
  assert.deepEqual(s6.teams, ["Whites", "Colours"]);
  assert.ok(s6.players.includes("Helmet"));
  assert.equal(s6.email, "organiser@example.com");
  assert.equal(s6.aliases.Gazprom, "Wilf");
  assert.ok(!s6.players.includes("Gazprom") && s6.players.includes("Wilf"));
});

// Replay every 5-a-side night of every season through the save function
const replay = { nights: 0, skipped: 0, doubleHeaders: 0 };
await test("replaying past nights rewrites every season CSV byte for byte", async () => {
  // Past seasons used names that aren't on today's players list, so allow every regular name ever used.
  const all = new Set();
  for (const [p, t] of files) if (/S\d+_results/.test(p)) for (const l of parseCsv(t).lines) { const n = fields(l)[0]; if (n && !n.includes("*")) all.add(n); }
  const savedPlayers = files.get("data/players.csv"), savedAliases = files.get("data/aliases.csv");
  files.set("data/players.csv", ["Name", ...all].join("\n") + "\n");
  files.set("data/aliases.csv", "Alias,Name\n");   // old spellings are allowed when replaying old seasons
  try {
    for (const [p, original] of [...files].filter(([p]) => /S\d+_results/.test(p))) {
      const season = p.match(/(S\d+)_results/)[1];
      const csv = parseCsv(original);
      const dates = [...new Set(csv.lines.map((l) => fields(l)).filter((f) => f[0]).map((f) => f[1]))];
      for (const date of dates) {
        const night = csv.lines.filter((l) => fields(l)[1] === date);
        const { paired, entry } = entryFromLines(night);
        // Nights the page can't produce (NoGame*, scores that don't pair up, rows split apart) are skipped
        const contiguous = csv.lines.findIndex((l) => fields(l)[1] === date) + night.length - 1 ===
          csv.lines.findLastIndex((l) => fields(l)[1] === date);
        if (!paired || !entry.games.length || night.some((l) => /^NoGame/.test(l)) || !contiguous ||
            night.some((l) => !fields(l)[2])) { replay.skipped++; continue; }
        const multi = entry.games.length > 1;
        // Take the night out (leaving a blank fixture row, as the season files have), then enter it again
        const at = csv.lines.findIndex((l) => fields(l)[1] === date);
        const without = csv.lines.filter((l) => fields(l)[1] !== date);
        without.splice(at, 0, `,${date},,,`);
        files.set(p, [csv.header, ...without].join("\n") + "\n");
        const r = await call(save, {
          method: "POST", url: "https://tnf-latch.pages.dev/api/save",
          body: { season, baseSha: sha(files.get(p)), baseNight: [], replace: false, entry },
        });
        assert.equal(r.status, 200, `${season} ${date}: ${JSON.stringify(r.json)}`);
        if (multi) {
          // Double-header: same rows; the 0-0 bonus rows' order in the CSV was arbitrary
          const after = files.get(p).split("\n"), before = original.split("\n");
          assert.deepEqual([...after].sort(), [...before].sort(), `${season} ${date}: rows differ`);
          const firstBonus = after.findIndex((l) => l.includes(`,${date},0,0,`));
          assert.ok(after.slice(firstBonus, firstBonus + 3).every((l) => l.includes(",0,0,")), "bonus rows come last");
          files.set(p, original);
          replay.doubleHeaders++;
        } else {
          assert.ok(files.get(p) === original, `${season} ${date}: file differs after re-entering`);
        }
        replay.nights++;
      }
    }
  } finally {
    files.set("data/players.csv", savedPlayers);
    files.set("data/aliases.csv", savedAliases);
  }
  console.log(`     ${replay.nights} nights replayed (${replay.doubleHeaders} double-headers), ${replay.skipped} skipped`);
  assert.equal(replay.doubleHeaders, 2, "both S5 double-header nights replayed");
});

const base = () => sha(files.get("data/S6_results.csv"));
const good = (over = {}) => ({
  date: "10/12/2026", notFive: false,
  sides: [
    { team: "Whites", score: 18, players: ["Helmet", "Gummy", "Einstein", "Novak", "Wilf"].map((name) => ({ name, guest: false })) },
    { team: "Colours", score: 21, players: [...["Aladdin", "JD", "Biggie", "Golfer"].map((name) => ({ name, guest: false })), { name: "Timo", guest: true }] },
  ],
  ...over,
});
const post = (handler, body, extra = {}) => call(handler, { method: "POST", url: "https://tnf-latch.pages.dev/api/x", body, ...extra });

await test("validation: unknown regular, wrong team size, duplicates, bad score, future date", async () => {
  const cases = [
    good({ sides: [{ ...good().sides[0], players: [...good().sides[0].players.slice(0, 4), { name: "Helmett", guest: false }] }, good().sides[1]] }),
    good({ sides: [{ ...good().sides[0], players: good().sides[0].players.slice(0, 4) }, good().sides[1]] }),
    good({ sides: [{ ...good().sides[0], players: [...good().sides[0].players.slice(0, 4), { name: "Aladdin", guest: false }] }, good().sides[1]] }),
    good({ sides: [{ ...good().sides[0], score: 41 }, good().sides[1]] }),
    good({ sides: [{ ...good().sides[0], score: 2.5 }, good().sides[1]] }),
    good({ sides: [good().sides[0], { ...good().sides[1], team: "Whites" }] }),
    good({ sides: [good().sides[0], { ...good().sides[1], team: "DARKS" }] }),
    good({ date: "01/01/2099" }),
    good({ date: "31/02/2026" }),
    good({ sides: [{ ...good().sides[0], players: [...good().sides[0].players.slice(0, 4), { name: "Bad,Name", guest: true }] }, good().sides[1]] }),
  ];
  for (const [i, entry] of cases.entries()) {
    const r = await post(save, { season: "S6", baseSha: base(), baseNight: [], entry });
    assert.equal(r.status, 400, `case ${i}: ${JSON.stringify(r.json)}`);
  }
});

await test("an old name is refused with a pointer to the current one", async () => {
  const e = good();
  e.sides[0].players[4] = { name: "Gazprom", guest: false };
  const r = await post(save, { season: "S6", baseSha: base(), baseNight: [], entry: e });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Gazprom is now listed as Wilf/);
});

await test("a new night fills the blank fixture rows for that date", async () => {
  const before = files.get("data/S6_results.csv");
  const r = await post(save, { season: "S6", baseSha: base(), baseNight: [], entry: good() });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const after = files.get("data/S6_results.csv");
  const lines = after.split("\n");
  assert.equal(lines.filter((l) => l.includes("10/12/2026")).length, 10);
  assert.ok(lines.includes("Timo*,10/12/2026,21,18,Colours"));
  assert.ok(lines.includes("Helmet,10/12/2026,18,21,Whites"));
  assert.equal(after.split("\n").length, before.split("\n").length, "same number of rows (blank rows replaced)");
  // 10/12 rows sit where the blank 10/12 rows were: right after 03/12
  const i = lines.findIndex((l) => l.includes("10/12/2026"));
  assert.ok(lines[i - 1].includes("03/12/2026"));
  assert.match(commits.at(-1).message, /Add S6 results 10\/12\/2026: Whites 18-21 Colours/);
  // The repo is public: no email in the commit, unless ORGANISER_NAMES gives a nickname
  assert.match(commits.at(-1).message, /Entered on the website$/);
  assert.ok(!commits.some((c) => /organiser|@/.test(c.message)), "no email in any commit message");
  const e2 = good({ date: "03/12/2026" });
  const night = files.get("data/S6_results.csv").split("\n").filter((l) => /^[^,].*03\/12\/2026/.test(l));
  const r2 = await call(save, { method: "POST", body: { season: "S6", baseSha: base(), baseNight: night, replace: true, entry: e2 },
    envOver: { ORGANISER_NAMES: "someone@x.com=Sam, Organiser@Example.com=Ed" } });
  assert.equal(r2.status, 200, JSON.stringify(r2.json));
  assert.match(commits.at(-1).message, /Entered on the website by Ed$/);
});

await test("saving over an existing night needs Replace", async () => {
  const r = await post(save, { season: "S6", baseSha: base(), baseNight: [], entry: good() });
  assert.equal(r.status, 200); // identical, so nothing to do
  assert.equal(r.json.unchanged, true);
  const changed = good({ sides: [{ ...good().sides[0], score: 19 }, good().sides[1]] });
  const night = files.get("data/S6_results.csv").split("\n").filter((l) => l.includes("10/12/2026") && l[0] !== ",");
  const r2 = await post(save, { season: "S6", baseSha: base(), baseNight: night, entry: changed });
  assert.equal(r2.status, 409);
  assert.equal(r2.json.code, "exists");
  const r3 = await post(save, { season: "S6", baseSha: base(), baseNight: night, replace: true, entry: changed });
  assert.equal(r3.status, 200, JSON.stringify(r3.json));
  assert.ok(files.get("data/S6_results.csv").includes("Helmet,10/12/2026,19,21,Whites"));
  assert.match(commits.at(-1).message, /^Update S6/);
});

await test("a save from an out-of-date page is refused if that night changed", async () => {
  const staleSha = base();
  const staleNight = files.get("data/S6_results.csv").split("\n").filter((l) => /^[^,].*10\/12\/2026/.test(l));
  // Someone else edits the same night
  await post(save, { season: "S6", baseSha: staleSha, baseNight: staleNight, replace: true,
    entry: good({ sides: [{ ...good().sides[0], score: 20 }, good().sides[1]] }) });
  const before = files.get("data/S6_results.csv");
  const r = await post(save, { season: "S6", baseSha: staleSha, baseNight: staleNight, replace: true,
    entry: good({ sides: [{ ...good().sides[0], score: 5 }, good().sides[1]] }) });
  assert.equal(r.status, 409);
  assert.equal(r.json.code, "changed");
  assert.ok(r.json.current.some((l) => l.includes(",20,21,")));
  assert.equal(files.get("data/S6_results.csv"), before, "nothing written");
});

await test("future dates are refused, and a stale page can't overwrite a night it never saw", async () => {
  const staleSha = sha("something older");
  const r = await post(save, { season: "S6", baseSha: staleSha, baseNight: [], entry: good({ date: "17/12/2026" }) });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /future/);
  const r2 = await post(save, { season: "S6", baseSha: staleSha, baseNight: [], replace: true,
    entry: good({ date: "26/11/2026" }) });
  // 26/11 has results the stale page didn't know about (baseNight empty), so this must be refused
  assert.equal(r2.status, 409);
  assert.equal(r2.json.code, "changed");
});

await test("GitHub refusing a stale write makes the function re-read and retry", async () => {
  // Simulate another commit landing between the function's read and write, once.
  const realFetch = globalThis.fetch;
  let injected = false;
  globalThis.fetch = async (url, init = {}) => {
    if (!injected && init.method === "PUT" && url.includes("S6_results")) {
      injected = true;
      files.set("data/S6_results.csv", files.get("data/S6_results.csv").replace(",17/06/2027,,,\n", ",17/06/2027,,,\n,24/06/2027,,,\n"));
    }
    return realFetch(url, init);
  };
  try {
    const night = files.get("data/S6_results.csv").split("\n").filter((l) => /^[^,].*10\/12\/2026/.test(l));
    const r = await post(save, { season: "S6", baseSha: base(), baseNight: night, replace: true,
      entry: good({ sides: [{ ...good().sides[0], score: 3 }, good().sides[1]] }) });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const t = files.get("data/S6_results.csv");
    assert.ok(t.includes(",24/06/2027,,,"), "the other change was kept");
    assert.ok(t.includes("Helmet,10/12/2026,3,21,Whites"));
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test("\"Not 5 a side\" allows other team sizes", async () => {
  const e = good({ notFive: true, date: "03/12/2026" });
  e.sides[0].players = e.sides[0].players.slice(0, 4);
  const night = files.get("data/S6_results.csv").split("\n").filter((l) => /^[^,].*03\/12\/2026/.test(l));
  const r = await post(save, { season: "S6", baseSha: base(), baseNight: night, replace: true, entry: e });
  assert.equal(r.status, 200, JSON.stringify(r.json));
});

await test("double-header: two games and 0-0 bonus rows in one save", async () => {
  const g1 = good().sides;
  const g2 = [
    { team: "Whites", score: 14, players: ["Helmet", "Gummy", "Calz", "Kim", "Noel"].map((name) => ({ name, guest: false })) },
    { team: "Colours", score: 12, players: ["Aladdin", "JD", "Venus", "Zola", "Snoop"].map((name) => ({ name, guest: false })) },
  ];
  const night = files.get("data/S6_results.csv").split("\n").filter((l) => /^[^,].*10\/12\/2026/.test(l));
  const r = await post(save, { season: "S6", baseSha: base(), baseNight: night, replace: true,
    entry: { date: "10/12/2026", bonus: true, games: [{ sides: g1 }, { sides: g2 }] } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const lines = files.get("data/S6_results.csv").split("\n").filter((l) => l.includes("10/12/2026"));
  assert.equal(lines.length, 24);
  assert.deepEqual(lines.slice(-4), ["Helmet,10/12/2026,0,0,Colours", "Gummy,10/12/2026,0,0,Colours",
    "Aladdin,10/12/2026,0,0,Colours", "JD,10/12/2026,0,0,Colours"]);
  assert.match(commits.at(-1).message, /Whites 18-21 Colours; Whites 14-12 Colours/);
  // the same player twice in one game is still refused
  const bad = [{ ...g2[0], players: [...g2[0].players.slice(0, 4), { name: "Helmet", guest: false }] }, g2[1]];
  bad[0].players[0] = { name: "Gilet", guest: false };
  bad[0].players[1] = { name: "Gilet", guest: false };
  const r2 = await post(save, { season: "S6", baseSha: base(), baseNight: lines, replace: true,
    entry: { date: "10/12/2026", bonus: true, games: [{ sides: g1 }, { sides: bad }] } });
  assert.equal(r2.status, 400);
  assert.match(r2.json.error, /Game 2: Gilet is picked twice/);
  // no bonus when unticked
  const r3 = await post(save, { season: "S6", baseSha: base(), baseNight: lines, replace: true,
    entry: { date: "10/12/2026", bonus: false, games: [{ sides: g1 }, { sides: g2 }] } });
  assert.equal(r3.status, 200, JSON.stringify(r3.json));
  assert.equal(files.get("data/S6_results.csv").split("\n").filter((l) => l.includes("10/12/2026")).length, 20);
});

await test("two games with the same score on one night are written so they stay apart", async () => {
  const p = (names) => names.map((name) => ({ name, guest: false }));
  const g1 = [{ team: "Whites", score: 10, players: p(["Helmet", "Gummy", "Einstein", "Novak", "Wilf"]) },
              { team: "Colours", score: 8, players: p(["Aladdin", "JD", "Biggie", "Golfer", "Zola"]) }];
  const g2 = [{ team: "Colours", score: 8, players: p(["Calz", "Kim", "Noel", "Snoop", "Venus"]) },
              { team: "Whites", score: 10, players: p(["Chef", "Cucky", "Gilet", "Keysey", "Pinkman"]) }];
  const night = files.get("data/S6_results.csv").split("\n").filter((l) => /^[^,].*10\/12\/2026/.test(l));
  const r = await post(save, { season: "S6", baseSha: base(), baseNight: night, replace: true,
    entry: { date: "10/12/2026", bonus: false, games: [{ sides: g1 }, { sides: g2 }] } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const teams = files.get("data/S6_results.csv").split("\n").filter((l) => l.includes("10/12/2026")).map((l) => fields(l)[4]);
  assert.deepEqual(teams, [...Array(5).fill("Whites"), ...Array(5).fill("Colours"), ...Array(5).fill("Whites"), ...Array(5).fill("Colours")]);
});

await test("add player: new name added, duplicate refused", async () => {
  const r = await post(addPlayer, { name: "Newbie" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(files.get("data/players.csv").endsWith("\nNewbie\n"));
  assert.equal((await post(addPlayer, { name: "newbie" })).status, 409);
  assert.equal((await post(addPlayer, { name: "Bad,Name" })).status, 400);
  const r2 = await post(addPlayer, { name: "spoons" });
  assert.equal(r2.status, 409);
  assert.match(r2.json.error, /Spoons is already on the list as JD/);
});

await test("start new season creates S7 with blank fixtures, once", async () => {
  const early = await post(newSeason, { firstDate: "03/12/2026", expected: "S7" });
  assert.equal(early.status, 400, "can't start before S6's last result");
  const r = await post(newSeason, { firstDate: "03/06/2027", expected: "S7" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const t = files.get("data/S7_results.csv");
  assert.ok(t.startsWith("Name,Date,GF,GA,Team\n,03/06/2027,,,\n"));
  assert.equal(t.trim().split("\n").length, 1 + 52 * 10);
  assert.equal((await post(newSeason, { firstDate: "03/06/2027", expected: "S7" })).status, 409);
  assert.ok(!files.has("data/S8_results.csv"));
});

await test("a season started early: the Enter page stays on S6 and S7 refuses S6's nights", async () => {
  const r = await call(getSeason);
  assert.equal(r.json.current, "S6");
  assert.equal(r.json.season, "S6");
  const s7 = sha(files.get("data/S7_results.csv"));
  const r2 = await post(save, { season: "S7", baseSha: s7, baseNight: [], entry: good() });
  assert.equal(r2.status, 400);
  assert.match(r2.json.error, /before Season 7 starts \(03\/06\/2027\)/);
});

console.log(`\n${passed} tests passed${process.exitCode ? ", some FAILED" : ""}`);
