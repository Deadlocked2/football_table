// Checks the Cloudflare Access login on every /api request.
//
// Cloudflare Access already blocks anyone who isn't signed in before this code runs. This is a
// second lock: it verifies Access's signed token itself, so the functions stay closed even if
// the Access rule is missing (for example on a preview URL). Without a valid token: 401.
import { UserError } from "./core.js";

let certCache = { at: 0, keys: null, domain: null };

function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function getKeys(domain) {
  if (certCache.keys && certCache.domain === domain && Date.now() - certCache.at < 3600_000) return certCache.keys;
  const res = await fetch(`https://${domain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new UserError("Couldn't check the login with Cloudflare Access.", 502);
  const { keys } = await res.json();
  certCache = { at: Date.now(), keys, domain };
  return keys;
}

function cookie(request, name) {
  const c = request.headers.get("Cookie") || "";
  const m = c.split(/;\s*/).find((p) => p.startsWith(name + "="));
  return m ? m.slice(name.length + 1) : null;
}

/** Returns the signed-in organiser's email, or throws a 401 UserError. */
export async function requireOrganiser(request, env) {
  const domain = (env.ACCESS_TEAM_DOMAIN || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
  const aud = env.ACCESS_AUD;
  if (!domain || !aud) {
    throw new UserError("The login isn't set up yet: ACCESS_TEAM_DOMAIN and ACCESS_AUD are missing.", 500);
  }
  const token = request.headers.get("Cf-Access-Jwt-Assertion") || cookie(request, "CF_Authorization");
  if (!token) throw new UserError("Please sign in.", 401);

  const parts = token.split(".");
  if (parts.length !== 3) throw new UserError("Please sign in again.", 401);
  let header, payload;
  try {
    header = b64urlJson(parts[0]);
    payload = b64urlJson(parts[1]);
  } catch {
    throw new UserError("Please sign in again.", 401);
  }
  if (header.alg !== "RS256") throw new UserError("Please sign in again.", 401);

  const jwk = (await getKeys(domain)).find((k) => k.kid === header.kid);
  if (!jwk) {
    certCache.keys = null; // keys may have rotated; next request refetches
    throw new UserError("Please sign in again.", 401);
  }
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new UserError("Please sign in again.", 401);

  const now = Math.floor(Date.now() / 1000);
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) throw new UserError("Please sign in again.", 401);
  if (payload.exp && payload.exp < now - 30) throw new UserError("Your login has expired. Please sign in again.", 401);
  if (payload.iss && payload.iss !== `https://${domain}`) throw new UserError("Please sign in again.", 401);

  const email = String(payload.email || "").toLowerCase();
  if (!email) throw new UserError("Please sign in again.", 401);

  // Optional extra allow-list kept with the site (Access's own list is the main one).
  const allowed = (env.ALLOWED_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (allowed.length && !allowed.includes(email)) throw new UserError("This email isn't allowed to enter results.", 403);
  return email;
}
