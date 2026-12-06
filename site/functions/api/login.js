// POST /api/login { password } : signs the organiser in with a 30-day cookie (see lib/auth.js).
import { login } from "../../lib/auth.js";

export async function onRequestPost({ request, env }) {
  const body = await request.json().catch(() => ({}));
  const cookie = await login(request, env, String(body.password || ""));
  return Response.json({ ok: true }, { headers: { "Set-Cookie": cookie } });
}
