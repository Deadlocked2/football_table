// Pure helpers shared by the Pages Functions: CSV handling and validation of a night's results.
// No network access here, so this file can be tested with plain Node (see tests/functions.test.mjs).

export const HEADER = "Name,Date,GF,GA,Team";
export const MAX_SCORE = 40;
export const MARGIE = 7;
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} .'’+()&\-]{0,39}$/u;  // no commas, quotes or line breaks

export class UserError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// ---------- Dates ----------
export function parseDate(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s || "").trim());
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt;
}
export function fmtDate(dt) {
  const p = (n) => String(n).padStart(2, "0");
  return `${p(dt.getUTCDate())}/${p(dt.getUTCMonth() + 1)}/${dt.getUTCFullYear()}`;
}

// ---------- CSV ----------
// The season files are simple: five columns, no quoting, LF line endings in the repo.
export function parseCsv(text) {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  if (lines[0].replace(/^﻿/, "").split(",").slice(0, 5).map((s) => s.trim()).join(",") !== HEADER) {
    throw new UserError(`The CSV header isn't ${HEADER}, so it can't be edited safely from the website.`, 500);
  }
  if (lines.some((l) => l.includes('"'))) {
    throw new UserError("The CSV contains quotes, so it can't be edited safely from the website.", 500);
  }
  return { header: lines[0], lines: lines.slice(1) };
}
export function fields(line) {
  const f = line.split(",");
  while (f.length < 5) f.push("");
  return f.map((x) => x.trim());
}
export function rowsOf(csv) {
  return csv.lines.map((l, i) => {
    const [name, date, gf, ga, team] = fields(l);
    return { line: i + 2, name, date, gf, ga, team };
  });
}
export function filledRows(csv) {
  return rowsOf(csv).filter((r) => r.name || r.gf || r.ga);
}
export function nightLines(csv, date) {
  return csv.lines.filter((l) => { const f = fields(l); return f[1] === date && (f[0] || f[2] || f[3]); });
}
export function serialise(csv) {
  return [csv.header, ...csv.lines].join("\n") + "\n";
}
export function teamsOf(csv) {
  const seen = [];
  for (const r of rowsOf(csv)) if (r.team && !seen.includes(r.team)) seen.push(r.team);
  return seen.length >= 2 ? seen.slice(0, 2) : ["Whites", "Colours"];
}

// ---------- Who saved ----------
// The repo is public, so commit messages never contain an organiser's email. ORGANISER_NAMES is an
// optional secret that maps emails to the nickname to show, e.g. "a@x.com=Ed, b@y.com=Sam".
export function savedBy(env, email) {
  for (const pair of String(env?.ORGANISER_NAMES || "").split(",")) {
    const [e, nick] = pair.split("=").map((x) => (x || "").trim());
    if (e && nick && e.toLowerCase() === String(email || "").toLowerCase() && NAME_RE.test(nick)) return ` by ${nick}`;
  }
  return "";
}

// ---------- Seasons ----------
// The first date in a season file (results or blank fixtures), or null.
export function firstDate(csv) {
  let first = null;
  for (const r of rowsOf(csv)) {
    const d = parseDate(r.date);
    if (d && (!first || d < first)) first = d;
  }
  return first;
}

// ---------- Players ----------
export function parsePlayers(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines[0] !== "Name") throw new UserError("data/players.csv should start with a Name header.", 500);
  return lines.slice(1);
}
// data/aliases.csv: Alias,Name. Other names a regular has used -> the one name the site shows.
export function parseAliases(text) {
  const lines = (text || "").replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean);
  const out = {};
  for (const l of lines.slice(1)) {
    const [alias, name] = l.split(",").map((x) => x.trim());
    if (alias && name) out[alias] = name;
  }
  return out;
}
export function cleanName(raw) {
  const name = String(raw || "").trim().replace(/\s+/g, " ");
  if (!NAME_RE.test(name)) {
    throw new UserError(`"${raw}" isn't a valid name. Use letters, numbers, spaces and . ' + ( ) & -, up to 40 characters.`);
  }
  return name;
}

// ---------- A night's results ----------
export const MAX_GAMES = 3;

/**
 * Checks a night entered on the page and returns the CSV lines to write.
 *
 * entry = {
 *   date: "dd/mm/yyyy",
 *   notFive: false,           // true if a team isn't 5 a side (1 to 8 players allowed)
 *   bonus: true,              // on a multi-game night, add a 0-0 row for each regular who played in 2+ games
 *   games: [{ sides: [{ team, score, players: [{ name, guest }] }, { ... }] }, ...]
 * }
 * The older single-game shape { date, unusual, sides } is still accepted.
 *
 * Lines come out in the order the CSVs already use: game 1 (both teams), game 2, ..., then the
 * 0-0 bonus rows. Bonus rows use the season's second team name, as in S5.
 */
export function validateNight(entry, { players, teams, aliases = {}, today = new Date() }) {
  const date = parseDate(entry?.date);
  if (!date) throw new UserError("The date must be a real date written dd/mm/yyyy.");
  const latest = new Date(today.getTime() + 36 * 3600 * 1000);
  if (date > latest) throw new UserError("That date is in the future.");
  if (date.getUTCFullYear() < 2020) throw new UserError("That date is too far in the past.");
  const d = fmtDate(date);

  const games = Array.isArray(entry?.games) ? entry.games : (entry?.sides ? [{ sides: entry.sides }] : null);
  if (!games || games.length < 1) throw new UserError("Enter at least one game.");
  if (games.length > MAX_GAMES) throw new UserError(`A night can have at most ${MAX_GAMES} games.`);
  const notFive = Boolean(entry.notFive ?? entry.unusual);

  const known = new Set(players);
  const out = [];
  let lastSide = "";
  const summary = [];
  const gamesPlayed = new Map();   // regular name -> number of games that night (in first-seen order)
  games.forEach((game, gi) => {
    const label = games.length > 1 ? `Game ${gi + 1}: ` : "";
    const sides = game?.sides;
    if (!Array.isArray(sides) || sides.length !== 2) throw new UserError(`${label}enter exactly two teams.`);
    const [a, b] = sides;
    for (const s of sides) {
      if (!teams.includes(s?.team)) throw new UserError(`${label}the team must be ${teams.join(" or ")}.`);
      if (!Number.isInteger(s.score) || s.score < 0 || s.score > MAX_SCORE) {
        throw new UserError(`${label}scores must be whole numbers from 0 to ${MAX_SCORE}.`);
      }
      if (!Array.isArray(s.players)) throw new UserError(`${label}each team needs a list of players.`);
    }
    if (a.team === b.team) throw new UserError(`${label}the two teams must be different.`);
    summary.push(`${a.team} ${a.score}-${b.score} ${b.team}`);

    const seen = new Set();
    // The build keeps two games with the same score apart by row order, so a game never starts
    // with the same team and score that the game before it ended with.
    const ordered = lastSide === `${a.team}|${a.score}|${b.score}` ? [[b, a], [a, b]] : [[a, b], [b, a]];
    lastSide = `${ordered[1][0].team}|${ordered[1][0].score}|${ordered[1][1].score}`;
    for (const [s, opp] of ordered) {
      const min = notFive ? 1 : 5, max = notFive ? 8 : 5;
      if (s.players.length < min || s.players.length > max) {
        throw new UserError(notFive
          ? `${label}${s.team} needs between 1 and 8 players.`
          : `${label}${s.team} needs exactly 5 players. Tick "Not 5 a side" for a different number.`);
      }
      for (const p of s.players) {
        let name = cleanName(String(p?.name || "").replace(/\*+$/, ""));
        if (p?.guest) {
          name += "*";
        } else if (aliases[name]) {
          throw new UserError(`${name} is now listed as ${aliases[name]}. Pick ${aliases[name]} instead.`);
        } else if (!known.has(name)) {
          throw new UserError(`${name} isn't on the players list. Add them first, or tick Guest.`);
        }
        const k = name.toLowerCase();
        if (seen.has(k)) throw new UserError(`${label}${name} is picked twice.`);
        seen.add(k);
        if (!p?.guest) gamesPlayed.set(name, (gamesPlayed.get(name) || 0) + 1);
        out.push(`${name},${d},${s.score},${opp.score},${s.team}`);
      }
    }
  });

  // Double-header bonus: a 0-0 row (counts as a draw, +0.5) for each regular who played 2+ games
  if (games.length > 1 && entry.bonus) {
    for (const [name, n] of gamesPlayed) if (n > 1) out.push(`${name},${d},0,0,${teams[1]}`);
  }
  return { date: d, lines: out, summary };
}

/**
 * Puts a night's lines into the CSV. Existing rows for that date (results or blank fixture rows)
 * are replaced in place; otherwise the night goes in date order.
 */
export function applyNight(csv, date, newLines) {
  const target = parseDate(date);
  const lines = [];
  let insertAt = -1;
  csv.lines.forEach((l) => {
    const f = fields(l);
    if (f[1] === date) {
      if (insertAt === -1) insertAt = lines.length;
      return; // drop: replaced below
    }
    lines.push(l);
  });
  if (insertAt === -1) {
    insertAt = lines.findIndex((l) => { const d = parseDate(fields(l)[1]); return d && d > target; });
    if (insertAt === -1) {
      // After the last dated row, so any empty trailing lines (",,,,") stay at the end
      let last = lines.length - 1;
      while (last >= 0 && !fields(lines[last])[1]) last--;
      insertAt = last + 1;
    }
  }
  lines.splice(insertAt, 0, ...newLines);
  return { header: csv.header, lines };
}

export function sameLines(a, b) {
  const norm = (x) => [...(x || [])].map((l) => fields(l).join(",")).sort().join("\n");
  return norm(a) === norm(b);
}

// ---------- New season ----------
export function newSeasonCsv(startDate, weeks = 52) {
  const start = parseDate(startDate);
  if (!start) throw new UserError("The first game date must be dd/mm/yyyy.");
  const lines = [];
  for (let w = 0; w < weeks; w++) {
    const d = fmtDate(new Date(start.getTime() + w * 7 * 86400000));
    for (let i = 0; i < 10; i++) lines.push(`,${d},,,`);
  }
  return serialise({ header: HEADER, lines });
}
