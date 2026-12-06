// Enter results page. Talks only to /api/* (behind the organiser password); the GitHub key never reaches here.
(function () {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const MARGIE = 7;

  let state = null;        // reply from /api/season
  let pending = null;      // what Review prepared
  let baseNight = [];      // CSV lines for the chosen date when the page loaded them

  // ---------- helpers ----------
  const pad = (n) => String(n).padStart(2, "0");
  const isoToUk = (iso) => { const [y, m, d] = iso.split("-"); return `${d}/${m}/${y}`; };
  const ukToIso = (uk) => { const [d, m, y] = uk.split("/"); return `${y}-${m}-${d}`; };
  function latestThursday() {
    const d = new Date();
    d.setDate(d.getDate() - ((d.getDay() - 4 + 7) % 7));
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function say(kind, html) {
    $("#status").innerHTML = html ? `<div class="msg ${kind}">${html}</div>` : "";
    if (html) $("#status").scrollIntoView({ behavior: "smooth", block: "center" });
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  async function api(path, body) {
    let res;
    try {
      res = await fetch(path, body
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" }
        : { credentials: "same-origin" });
    } catch {
      throw new Error("Couldn't reach the server. Check your connection and try again. Nothing was saved, but what you entered is kept on this device.");
    }
    let j = null;
    try { j = await res.json(); } catch { /* not JSON */ }
    if (!j) throw new Error(`The server said ${res.status}. Nothing was saved, but what you entered is kept on this device.`);
    if (!res.ok) throw Object.assign(new Error(j.error || `The server said ${res.status}.`), { data: j, status: res.status });
    return j;
  }

  // ---------- loading ----------
  async function load(season) {
    state = await api("/api/season" + (season ? `?season=${encodeURIComponent(season)}` : ""));
    $("#who").textContent = `Signed in. Entering results for Season ${state.season.slice(1)}.`;
    $("#login").hidden = true;
    $("#logout").hidden = false;
    $(".season-pick").hidden = false;
    $("main > details").hidden = false;
    $("#season").innerHTML = state.seasons.slice().reverse()
      .map((s) => `<option value="${s}"${s === state.season ? " selected" : ""}>Season ${s.slice(1)}${s === state.current ? " (current)" : ""}</option>`).join("");
    const nights = [...new Set(state.rows.map((r) => r.date))]
      .sort((a, b) => ukToIso(b).localeCompare(ukToIso(a)));
    $("#night-pick").innerHTML = `<option value="">Choose…</option>` + nights.map((d) => `<option>${d}</option>`).join("");
    const seasonDates = state.rows.map((r) => ukToIso(r.date)).concat(state.fixtureDates.map(ukToIso)).sort();
    // Start on the first fixture after the last saved night that isn't in the future; else the latest Thursday
    const lastSaved = nights.length ? ukToIso(nights[0]) : "";
    const soon = new Date(Date.now() + 36 * 3600e3).toISOString().slice(0, 10);
    const nextFixture = state.fixtureDates.map(ukToIso).filter((d) => d > lastSaved && d <= soon).sort()[0];
    let start = nextFixture || latestThursday();
    if (state.season !== state.current && seasonDates.length) start = nextFixture || seasonDates[seasonDates.length - 1];
    const draft = readDraft();
    if (draft && draft.season === state.season && draft.date) start = ukToIso(draft.date);   // pick up where you left off
    $("#date").value = start;
    $("#form").hidden = false;
    $("#review").hidden = true;
    loadNight();
  }

  // ---------- games and player slots ----------
  const MAX_GAMES = 3;
  const notFive = () => $("#not-five").checked;

  function playerOptions(selected) {
    const names = state.players.slice().sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
    return `<option value="">Pick a player…</option>` +
      names.map((n) => `<option${n === selected ? " selected" : ""}>${esc(n)}</option>`).join("") +
      `<option value="__guest__">Guest (ringer)…</option>`;
  }
  function makeSlot(container, value = "") {
    const guest = value.endsWith("*");
    const div = document.createElement("div");
    div.className = "slot";
    div.innerHTML = `
      <select class="pick" aria-label="Player">${playerOptions(guest ? "" : value)}</select>
      <button type="button" class="btn remove" title="Remove this player" aria-label="Remove player" hidden>✕</button>
      <input type="text" class="guest-name" placeholder="Guest's name (gets a *)" aria-label="Guest's name (gets a *)" maxlength="40" hidden>`;
    const pick = $(".pick", div), gname = $(".guest-name", div);
    if (guest) { pick.value = "__guest__"; gname.hidden = false; gname.value = value.replace(/\*+$/, ""); }
    pick.addEventListener("change", () => { gname.hidden = pick.value !== "__guest__"; if (!gname.hidden) gname.focus(); });
    $(".remove", div).addEventListener("click", () => { div.remove(); refreshGames(); });
    $(".remove", div).hidden = !notFive();
    container.appendChild(div);
    refreshLabels();
  }
  function teamSelect(value) {
    return `<select class="team-name" aria-label="Team">${state.teams.map((t) => `<option${t === value ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
  }

  // sides: [{ team, score, names: [...] }, { ... }]
  function addGame(sides) {
    const box = $("#games");
    if (box.children.length >= MAX_GAMES) return;
    const game = document.createElement("section");
    game.className = "game-entry";
    sides = sides || [{ team: state.teams[0], names: [] }, { team: state.teams[1], names: [] }];
    game.innerHTML = `
      <div class="row game-head"><h2 class="game-title"></h2>
        <button type="button" class="btn remove-game">Remove this game</button></div>
      <div class="teams">${[0, 1].map((i) => `
        <div class="card side" data-side="${i}">
          <div class="row">${teamSelect(sides[i].team)}
            <input class="score-in" type="number" inputmode="numeric" min="0" max="40" step="1" placeholder="0" aria-label="Score" value="${sides[i].score ?? ""}"></div>
          <div class="slots"></div>
          <button type="button" class="btn add-slot" hidden>+ Add player</button>
        </div>`).join("")}</div>`;
    box.appendChild(game);
    $$(".side", game).forEach((card, i) => {
      const slots = $(".slots", card);
      const names = sides[i].names || [];
      const n = notFive() ? Math.max(names.length, 1) : 5;
      for (let k = 0; k < Math.max(n, names.length); k++) makeSlot(slots, names[k] || "");
      $(".add-slot", card).addEventListener("click", () => { if (slots.children.length < 8) makeSlot(slots); });
      $(".team-name", card).addEventListener("change", (ev) => {
        const other = $$(".team-name", game)[1 - i];
        if (other.value === ev.target.value) other.value = state.teams.find((t) => t !== ev.target.value) || other.value;
        refreshLabels();
      });
    });
    $(".remove-game", game).addEventListener("click", () => { game.remove(); refreshGames(); });
    refreshGames();
  }
  // Screen readers hear "Game 2, Whites player 3" rather than ten controls all called "Player"
  function refreshLabels() {
    const games = $$("#games .game-entry");
    games.forEach((g, gi) => {
      const prefix = games.length > 1 ? `Game ${gi + 1}, ` : "";
      $$(".side", g).forEach((card) => {
        const team = $(".team-name", card).value;
        $(".team-name", card).setAttribute("aria-label", `${prefix}team`);
        $(".score-in", card).setAttribute("aria-label", `${prefix}${team} score`);
        $$(".slot", card).forEach((slot, k) => {
          $(".pick", slot).setAttribute("aria-label", `${prefix}${team} player ${k + 1}`);
          $(".remove", slot).setAttribute("aria-label", `Remove ${team} player ${k + 1}`);
          $(".guest-name", slot).setAttribute("aria-label", `${prefix}${team} player ${k + 1}: guest's name (gets a *)`);
        });
      });
    });
  }
  function refreshGames() {
    refreshLabels();
    const games = $$("#games .game-entry");
    games.forEach((g, i) => {
      $(".game-title", g).textContent = games.length > 1 ? `Game ${i + 1}` : "";
      $(".remove-game", g).hidden = games.length === 1;
    });
    $("#multi-opts").hidden = games.length < 2;
    $("#add-game").hidden = games.length >= MAX_GAMES;
    const on = notFive();
    $$(".add-slot").forEach((b) => (b.hidden = !on));
    $$(".slot .remove").forEach((b) => (b.hidden = !on));
  }
  $("#not-five").addEventListener("change", () => {
    if (!notFive()) $$(".slots").forEach((s) => { while (s.children.length > 5) s.lastChild.remove(); while (s.children.length < 5) makeSlot(s); });
    refreshGames();
  });
  $("#add-game").addEventListener("click", () => {
    if ($$("#games .game-entry").length === 1) $("#bonus").checked = true;   // the usual double-header rule
    addGame();
    $$("#games .game-entry").at(-1).scrollIntoView({ behavior: "smooth", block: "start" });
  });

  // ---------- a night ----------
  // Splits a saved night into games: each side is paired with the side whose score mirrors it,
  // and 0-0 rows for players who also played a real game are the double-header bonus.
  function gamesFromRows(rows) {
    // Show each regular under their current name (data/aliases.csv); ringers keep their name
    const al = state.aliases || {};
    rows = rows.map((r) => (r.name.includes("*") || !al[r.name] ? r : { ...r, name: al[r.name] }));
    const sides = [];
    const bonus = [];
    // Same rule as the build (league.side_numbers): rows in CSV order; a new side starts when the
    // colour and score change from the row before, or when a name repeats. So two games with the
    // same score on one night stay apart.
    const count = {};
    let cur = null;
    for (const r of rows) {
      if (r.gf === "0" && r.ga === "0" && !r.name.includes("*") && rows.some((o) => o !== r && o.name === r.name)) {
        bonus.push(r.name); continue;
      }
      const key = `${r.team}|${r.gf}|${r.ga}`;
      if (!cur || cur.key !== key || cur.names.includes(r.name)) {
        count[key] = (count[key] ?? -1) + 1;
        sides.push((cur = { key, n: count[key], team: r.team, gf: r.gf, ga: r.ga, names: [] }));
      }
      cur.names.push(r.name);
    }
    const games = [];
    const used = new Set();
    sides.forEach((s, i) => {
      if (used.has(i)) return;
      used.add(i);
      const j = sides.findIndex((o, k) => !used.has(k) && o.team !== s.team && o.gf === s.ga && o.ga === s.gf && o.n === s.n);
      if (j === -1) { games.push(null); return; }   // can't be paired: not editable here
      used.add(j);
      games.push([{ team: s.team, score: Number(s.gf), names: s.names }, { team: sides[j].team, score: Number(sides[j].gf), names: sides[j].names }]);
    });
    return { games, bonus };
  }

  // ---------- unsaved entries ----------
  // What's on the form, minus the date, to tell whether anything has been picked since the night loaded.
  const DRAFT_KEY = "tnf-enter-draft";
  let loadedSnap = "";
  let shownDate = "";
  function snapshot() {
    const { entry } = collect();
    return JSON.stringify([entry.notFive, entry.bonus, entry.games]);
  }
  const dirty = () => Boolean(state) && !$("#form").hidden && snapshot() !== loadedSnap;
  function readDraft() {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || "null"); } catch { return null; }
  }
  function saveDraft() {
    if (!state || !shownDate) return;
    try {
      if (snapshot() === loadedSnap) {
        const d = readDraft();
        if (d && d.season === state.season && d.date === shownDate) localStorage.removeItem(DRAFT_KEY);
        return;
      }
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ season: state.season, date: shownDate, entry: collect().entry, snap: snapshot() }));
    } catch { /* private mode: no drafts */ }
  }
  const clearDraft = () => { try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ } };
  function restoreDraft(d) {
    $("#not-five").checked = Boolean(d.entry.notFive);
    $("#bonus").checked = Boolean(d.entry.bonus);
    $("#games").innerHTML = "";
    (d.entry.games || []).forEach((g) => addGame(g.sides.map((sd) => ({
      team: sd.team, score: Number.isFinite(sd.score) ? sd.score : "",
      names: sd.players.map((p) => p.name + (p.guest ? "*" : "")),
    }))));
    refreshGames();
  }
  const okToLeave = (what) => !dirty() || confirm(`${what} clears the players you've picked for ${shownDate}. Carry on?`);
  $("#form").addEventListener("input", saveDraft);
  $("#form").addEventListener("change", saveDraft);
  $("#games").addEventListener("click", () => setTimeout(saveDraft, 0));

  let nightEditable = true;
  function loadNight() {
    const date = isoToUk($("#date").value || latestThursday());
    const rows = state.rows.filter((r) => r.date === date);
    baseNight = rows.map((r) => `${r.name},${r.date},${r.gf},${r.ga},${r.team}`);
    const { games, bonus } = gamesFromRows(rows);
    nightEditable = !games.includes(null) && games.length <= MAX_GAMES;
    const multi = games.length > 1 ? ` (${games.length} games)` : "";
    if (!nightEditable) {
      $("#night-note").innerHTML = `<div class="msg warn">${date} can't be shown here because its scores don't pair up into games. Edit the CSV directly.</div>`;
    } else if (rows.length) {
      $("#night-note").innerHTML = `<div class="msg warn">${date} already has results${multi}. They're loaded below. Saving will replace them.</div>`;
    } else {
      $("#night-note").innerHTML = "";
    }
    const good = games.filter(Boolean);
    $("#not-five").checked = good.some((g) => g.some((s) => s.names.length !== 5));
    $("#bonus").checked = rows.length ? bonus.length > 0 : true;
    $("#games").innerHTML = "";
    if (good.length) good.forEach((g) => addGame(g)); else addGame();
    shownDate = date;
    loadedSnap = snapshot();
    // An entry that wasn't saved (page closed, or the login expired): offer to bring it back
    const d = readDraft();
    if (d && d.season === state.season && d.date === date && d.snap !== loadedSnap && nightEditable) {
      const note = document.createElement("div");
      note.className = "msg warn";
      note.innerHTML = `You have an unsaved entry for ${esc(date)} on this device. <button type="button" class="btn">Restore it</button>`;
      $("button", note).addEventListener("click", () => { restoreDraft(d); note.remove(); });
      $("#night-note").appendChild(note);
    }
  }
  $("#date").addEventListener("change", (ev) => {
    ev.stopPropagation();   // not a form edit, so don't save a draft for the new date
    if (!okToLeave("Changing the date")) { $("#date").value = ukToIso(shownDate); return; }
    loadNight();
  });
  $("#night-pick").addEventListener("change", (ev) => {
    ev.stopPropagation();
    const d = $("#night-pick").value;
    $("#night-pick").value = "";
    if (!d || !okToLeave(`Opening ${d}`)) return;
    $("#date").value = ukToIso(d);
    loadNight();
  });
  $("#season").addEventListener("change", () => {
    if (!okToLeave("Changing the season")) { $("#season").value = state.season; return; }
    say("", "");
    load($("#season").value).catch(onError);
  });

  // ---------- review ----------
  function collect() {
    const problems = [];
    const date = $("#date").value ? isoToUk($("#date").value) : "";
    if (!date) problems.push("Pick a date.");
    const gameEls = $$("#games .game-entry");
    const games = gameEls.map((g, gi) => {
      const label = gameEls.length > 1 ? `Game ${gi + 1}, ` : "";
      const sides = $$(".side", g).map((card) => {
        const team = $(".team-name", card).value;
        const raw = $(".score-in", card).value.trim();
        const score = /^\d+$/.test(raw) ? Number(raw) : NaN;
        if (!Number.isInteger(score) || score < 0 || score > 40) problems.push(`${label}${team}: the score must be a whole number from 0 to 40.`);
        const players = [];
        $$(".slot", card).forEach((s) => {
          const v = $(".pick", s).value;
          if (v === "__guest__") {
            const gn = $(".guest-name", s).value.trim().replace(/\*+$/, "");
            if (!gn) problems.push(`${label}${team}: type the guest's name, or pick a player.`);
            else players.push({ name: gn, guest: true });
          } else if (v) players.push({ name: v, guest: false });
          else problems.push(`${label}${team}: a player slot is empty${notFive() ? " (remove it with ✕ if not needed)" : ""}.`);
        });
        return { team, score, players };
      });
      if (sides[0].team === sides[1].team) problems.push(`${label}the two teams must be different.`);
      const names = sides.flatMap((s) => s.players.map((p) => (p.name + (p.guest ? "*" : "")).toLowerCase()));
      const dup = names.find((n, i) => names.indexOf(n) !== i);
      if (dup) problems.push(`${label}${dup} is picked twice.`);
      return { sides };
    });
    if (date && new Date(ukToIso(date)) > new Date(Date.now() + 36 * 3600e3)) problems.push("That date is in the future.");
    return { problems, entry: { date, notFive: notFive(), bonus: games.length > 1 && $("#bonus").checked, games } };
  }

  $("#form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (!nightEditable) { say("error", "This night must be edited in the CSV directly."); return; }
    const { problems, entry } = collect();
    if (problems.length) { say("error", problems.map(esc).join("<br>")); return; }
    for (const { sides: [a, b] } of entry.games) {
      if (Math.abs(a.score - b.score) >= MARGIE &&
          !confirm(`Margie, is that right? ${a.team} ${a.score} – ${b.score} ${b.team} is a ${Math.abs(a.score - b.score)}-goal gap.`)) return;
    }
    const lines = [];
    const count = new Map();
    let lastSide = "";
    for (const { sides: [a, b] } of entry.games) {
      // Same order as the server writes (lib/core.js validateNight)
      const ordered = lastSide === `${a.team}|${a.score}|${b.score}` ? [[b, a], [a, b]] : [[a, b], [b, a]];
      lastSide = `${ordered[1][0].team}|${ordered[1][0].score}|${ordered[1][1].score}`;
      for (const [s, o] of ordered) for (const p of s.players) {
        lines.push(`${p.name}${p.guest ? "*" : ""},${entry.date},${s.score},${o.score},${s.team}`);
        if (!p.guest) count.set(p.name, (count.get(p.name) || 0) + 1);
      }
    }
    const bonusNames = entry.bonus ? [...count].filter(([, n]) => n > 1).map(([n]) => n) : [];
    bonusNames.forEach((n) => lines.push(`${n},${entry.date},0,0,${state.teams[1]}`));
    pending = { entry, lines };
    say("", "");
    $("#review-summary").innerHTML = `<b>${esc(entry.date)}</b>: ` + entry.games.map(({ sides: [a, b] }) =>
      `${esc(a.team)} <b>${a.score} – ${b.score}</b> ${esc(b.team)}`).join(" · ") +
      (bonusNames.length ? `<br>0–0 bonus for ${bonusNames.map(esc).join(", ")}` : "");
    $("#review-file").textContent = `data/${state.season}_results.csv`;
    $("#review-lines").textContent = lines.join("\n");
    $("#replace-row").hidden = baseNight.length === 0;
    $("#replace").checked = false;
    $("#form").hidden = true;
    $("#review").hidden = false;
    $("#review").scrollIntoView({ behavior: "smooth" });
  });
  $("#back").addEventListener("click", () => { $("#review").hidden = true; $("#form").hidden = false; });

  $("#save").addEventListener("click", async () => {
    if (!pending) return;
    if (baseNight.length && !$("#replace").checked) { say("error", "Tick “Replace” to overwrite the results already saved for this night."); return; }
    const btn = $("#save");
    btn.disabled = true; btn.textContent = "Saving…";
    try {
      const r = await api("/api/save", {
        season: state.season, baseSha: state.sha, baseNight, replace: $("#replace").checked, entry: pending.entry,
      });
      const link = r.commit ? ` <a href="${esc(r.commit)}" target="_blank" rel="noopener">See the change</a>.` : "";
      clearDraft();
      say("ok", r.unchanged ? "Nothing changed: those results were already saved."
        : `Saved ${esc(r.date)}. The website will show it in about 2 minutes.${link}`);
      await load(state.season);
    } catch (e) {
      if (e.status === 401) { onError(e); return; }
      let html = esc(e.message);
      if (e.data?.current?.length) html += `<pre class="preview">${esc(e.data.current.join("\n"))}</pre>`;
      if (e.data?.code === "changed") { html += "Reload the page to see the latest version."; }
      say("error", html);
      $("#review").hidden = true; $("#form").hidden = false;
    } finally {
      btn.disabled = false; btn.textContent = "Save";
    }
  });

  // ---------- add player ----------
  $("#new-player").addEventListener("click", async () => {
    const name = (prompt("New regular player's name (as it should appear in the table):") || "").trim();
    if (!name) return;
    if (!confirm(`Add “${name}” to the players list? Check the spelling: it can't be changed from here.`)) return;
    try {
      const r = await api("/api/players", { name });
      state.players = r.players;
      $$(".slot .pick").forEach((sel) => { const v = sel.value; sel.innerHTML = playerOptions(v); sel.value = v; });
      say("ok", `${esc(r.name)} added to the players list.`);
    } catch (e) { onError(e); }
  });

  // ---------- new season ----------
  $("#start-season").addEventListener("click", async () => {
    const iso = $("#first-date").value;
    if (!iso) { say("error", "Pick the date of the first game of the new season."); return; }
    const latest = state.seasons[state.seasons.length - 1];
    const next = `S${Number(latest.slice(1)) + 1}`;
    if (!confirm(`Create Season ${next.slice(1)} starting ${isoToUk(iso)}? Only do this when Season ${latest.slice(1)}'s last result is in.`)) return;
    try {
      const r = await api("/api/new-season", { firstDate: isoToUk(iso), expected: next });
      say("ok", `Season ${esc(r.season.slice(1))} created.`);
      await load(r.season);
    } catch (e) { onError(e); }
  });

  // ---------- build warnings ----------
  fetch("/build-info.json", { cache: "no-store" }).then((r) => r.json()).then((info) => {
    const w = info.warnings || [];
    $("#warnings").innerHTML = w.length
      ? `<ul class="warnings">${w.map((x) => `<li>${esc(x.season)} line ${x.line}: ${esc(x.message)}</li>`).join("")}</ul>`
      : `<p class="note">None. Last built ${esc(new Date(info.built).toLocaleString("en-GB"))}.</p>`;
  }).catch(() => { $("#warnings").innerHTML = `<p class="note">Couldn't load the build report.</p>`; });

  // ---------- signing in and out ----------
  function showLogin(message) {
    state = null;
    $("#form").hidden = true;
    $("#review").hidden = true;
    $("#logout").hidden = true;
    $(".season-pick").hidden = true;   // nothing to pick until signed in
    $("main > details").hidden = true;
    $("#who").textContent = "Sign in to enter results.";
    $("#login").hidden = false;
    say(message ? "error" : "", message ? esc(message) : "");
    $("#password").focus();
  }
  // A 401 from any call means the login is missing or has expired: ask for the password again.
  const onError = (e) => (e.status === 401 && e.data?.code === "login"
    ? showLogin(e.message === "Please sign in." ? "" : `${e.message} What you entered is kept on this device.`)
    : say("error", esc(e.message)));
  $("#login").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const btn = $("#login button");
    btn.disabled = true;
    try {
      await api("/api/login", { password: $("#password").value });
      $("#password").value = "";
      say("", "");
      await load();
    } catch (e) {
      say("error", esc(e.message));
    } finally {
      btn.disabled = false;
    }
  });
  $("#logout").addEventListener("click", async () => {
    if (!okToLeave("Signing out")) return;
    try { await api("/api/logout", {}); } catch { /* signed out locally anyway */ }
    showLogin();
  });

  load().catch(onError);
})();
