// Runs before every /api/* function: checks the login and turns errors into JSON replies.
import { requireOrganiser } from "../../lib/access.js";
import { UserError } from "../../lib/core.js";

export async function onRequest(context) {
  const { request, env } = context;
  try {
    if (request.method !== "GET") {
      // Only accept writes sent by our own page (blocks cross-site form posts).
      const origin = request.headers.get("Origin");
      if (origin && new URL(origin).host !== new URL(request.url).host) {
        throw new UserError("Requests must come from the Enter results page.", 403);
      }
      if (!(request.headers.get("Content-Type") || "").includes("application/json")) {
        throw new UserError("Expected JSON.", 415);
      }
    }
    context.data.email = await requireOrganiser(request, env);
    const res = await context.next();
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch (err) {
    if (err instanceof UserError) {
      return Response.json({ error: err.message, ...err.extra }, { status: err.status, headers: { "Cache-Control": "no-store" } });
    }
    console.error(err);
    return Response.json({ error: "Something went wrong on the server. Nothing was saved." }, { status: 500 });
  }
}
