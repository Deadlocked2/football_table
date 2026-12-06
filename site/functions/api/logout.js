// POST /api/logout : signs this browser out.
import { logoutCookie } from "../../lib/auth.js";

export async function onRequestPost() {
  return Response.json({ ok: true }, { headers: { "Set-Cookie": logoutCookie() } });
}
