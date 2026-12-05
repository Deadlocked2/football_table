// Local preview of the whole site, including the Enter results page, with no Cloudflare or GitHub.
//
//   python site/build.py          (once, to make site/dist)
//   node site/tests/dev-server.mjs
//   open http://localhost:8788
//
// The login is faked (you're "you@example.com") and saves go to an in-memory copy of data/,
// so nothing on disk or on GitHub changes. Restart the server to start again.
import http from "node:http";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { createHash, webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { onRequest as middleware } from "../functions/api/_middleware.js";
import { onRequestGet as getSeason } from "../functions/api/season.js";
import { onRequestPost as save } from "../functions/api/save.js";
import { onRequestPost as addPlayer } from "../functions/api/players.js";
import { onRequestPost as newSeason } from "../functions/api/new-season.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, "..", "dist");
const DATA = path.join(HERE, "..", "..", "data");
const PORT = Number(process.env.PORT || 8788);
const TEAM = "local.cloudflareaccess.com", AUD = "local";

const files = new Map();
for (const f of readdirSync(DATA).filter((f) => f.endsWith(".csv"))) {
  files.set(`data/${f}`, readFileSync(path.join(DATA, f), "utf8").replace(/\r\n/g, "\n"));
}
const sha = (t) => createHash("sha1").update(t).digest("hex");

const { publicKey, privateKey } = await webcrypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await webcrypto.subtle.exportKey("jwk", publicKey)), kid: "k" };
const b64url = (b) => Buffer.from(b).toString("base64url");
async function token() {
  const h = b64url(JSON.stringify({ alg: "RS256", kid: "k" }));
  const p = b64url(JSON.stringify({ aud: [AUD], email: "you@example.com", iss: `https://${TEAM}`, exp: Math.floor(Date.now() / 1000) + 3600 }));
  return `${h}.${p}.${b64url(await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${h}.${p}`)))}`;
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  if (u.host === TEAM) return Response.json({ keys: [jwk] });
  if (u.host !== "api.github.com") return realFetch(url, init);
  const p = decodeURIComponent(u.pathname.replace(/^\/repos\/[^/]+\/[^/]+\/contents\//, ""));
  if (!init.method || init.method === "GET") {
    if (p === "data") return Response.json([...files.keys()].map((k) => ({ name: k.slice(5) })));
    if (!files.has(p)) return new Response("{}", { status: 404 });
    return Response.json({ content: Buffer.from(files.get(p)).toString("base64"), sha: sha(files.get(p)) });
  }
  const body = JSON.parse(init.body);
  if (files.has(p) && body.sha !== sha(files.get(p))) return new Response("{}", { status: 409 });
  if (files.has(p) && !body.sha) return new Response("{}", { status: 422 });
  files.set(p, Buffer.from(body.content, "base64").toString("utf8"));
  console.log(`[fake commit] ${p}: ${body.message.split("\n")[0]}`);
  return Response.json({ commit: { html_url: "https://github.com/example/commit/local" }, content: { sha: sha(files.get(p)) } });
};
const env = { GITHUB_TOKEN: "local", GITHUB_REPO: "example/football_table", ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
const routes = { "GET /api/season": getSeason, "POST /api/save": save, "POST /api/players": addPlayer, "POST /api/new-season": newSeason };
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".png": "image/png" };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname.startsWith("/api/")) {
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) { res.writeHead(404).end("{}"); return; }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const headers = new Headers(req.headers);
    headers.set("Cf-Access-Jwt-Assertion", await token());
    const request = new Request(url, { method: req.method, headers, body: req.method === "GET" ? undefined : Buffer.concat(chunks) });
    const ctx = { request, env, data: {} };
    ctx.next = () => handler(ctx);
    const r = await middleware(ctx);
    res.writeHead(r.status, { "Content-Type": "application/json" }).end(await r.text());
    return;
  }
  let file = path.join(DIST, decodeURIComponent(url.pathname));
  if (!file.startsWith(DIST)) { res.writeHead(403).end(); return; }
  if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (!existsSync(file)) { res.writeHead(404).end("Not found"); return; }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" }).end(readFileSync(file));
}).listen(PORT, () => console.log(`Preview on http://localhost:${PORT} (saves are in memory only)`));
