// Organiser login: one password (the Cloudflare secret ORGANISER_PASSWORD) and a signed cookie.
//
// After the right password, the browser gets a cookie that says "signed in until <time>", signed
// with HMAC-SHA256. The signing key is made from SESSION_SECRET and the password together, so
// changing either one signs everyone out. Without both secrets every request is refused (fail closed),
// which also keeps preview builds (which don't get the Production secrets) locked.
import { UserError } from "./core.js";

export const COOKIE = "__Host-tnf_session";
export const SESSION_DAYS = 30;
const enc = new TextEncoder();

function secrets(env) {
  const password = env.ORGANISER_PASSWORD || "";
  const secret = env.SESSION_SECRET || "";
  if (!password || secret.length < 32) {
    throw new UserError("The login isn't set up yet: ORGANISER_PASSWORD and SESSION_SECRET (32+ characters) are needed.", 500);
  }
  return { password, secret };
}

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hmacKey(raw) {
  return crypto.subtle.importKey("raw", typeof raw === "string" ? enc.encode(raw) : raw,
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function signingKey(env) {
  const { password, secret } = secrets(env);
  const derived = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(`session-key|${password}`));
  return hmacKey(derived);
}

// Same time whatever the input: both sides are hashed with a key first, then compared in full.
async function sameText(a, b, secret) {
  const key = await hmacKey(secret);
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.sign("HMAC", key, enc.encode(String(s)))));
  const xa = new Uint8Array(x), ya = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < xa.length; i++) diff |= xa[i] ^ ya[i];
  return diff === 0;
}

function cookieValue(request, name) {
  const c = request.headers.get("Cookie") || "";
  const m = c.split(/;\s*/).find((p) => p.startsWith(name + "="));
  return m ? m.slice(name.length + 1) : null;
}

/** Throws a 401 UserError unless the request has a valid session cookie. */
export async function requireOrganiser(request, env) {
  const key = await signingKey(env);   // checks the secrets are set, even with no cookie
  const value = cookieValue(request, COOKIE);
  if (!value) throw new UserError("Please sign in.", 401, { code: "login" });
  const m = /^v1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!m) throw new UserError("Please sign in again.", 401, { code: "login" });
  const sig = Uint8Array.from(atob(m[2].replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
  const ok = await crypto.subtle.verify("HMAC", key, sig, enc.encode(`v1.${m[1]}`));   // constant time
  if (!ok) throw new UserError("Please sign in again.", 401, { code: "login" });
  if (Number(m[1]) * 1000 < Date.now()) throw new UserError("Your login has expired. Please sign in again.", 401, { code: "login" });
  return "organiser";
}

// ---------- Slowing down guesses ----------
// Kept in memory, so it's per Cloudflare server and resets now and then: enough to make guessing
// slow, alongside the one-second pause on every wrong password. Use a long password.
const failures = new Map();   // ip -> { n, until }
const MAX_TRIES = 5, LOCK_MS = 15 * 60 * 1000;

export function checkThrottle(ip, now = Date.now()) {
  const f = failures.get(ip);
  if (f && f.n >= MAX_TRIES && f.until > now) {
    throw new UserError(`Too many wrong passwords. Try again in ${Math.ceil((f.until - now) / 60000)} minutes.`, 429);
  }
}
function recordFailure(ip, now = Date.now()) {
  const f = failures.get(ip);
  const n = f && f.until > now ? f.n + 1 : 1;
  failures.set(ip, { n, until: now + LOCK_MS });
  if (failures.size > 10000) failures.clear();
}
export const resetThrottle = () => failures.clear();   // for tests

/** Checks a password. Returns the Set-Cookie header value for a new session. */
export async function login(request, env, password, { pause = 1000 } = {}) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  checkThrottle(ip);
  const s = secrets(env);
  if (!(await sameText(password || "", s.password, s.secret))) {
    recordFailure(ip);
    await new Promise((r) => setTimeout(r, pause));
    throw new UserError("That password isn't right.", 401, { code: "login" });
  }
  failures.delete(ip);
  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const sig = await crypto.subtle.sign("HMAC", await signingKey(env), enc.encode(`v1.${exp}`));
  return `${COOKIE}=v1.${exp}.${b64url(sig)}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Strict`;
}

export const logoutCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
