// Small enhancements for the static pages: season picker, bump chart highlighting, "Save image".
(function () {
  "use strict";

  // ---------- Season picker: same page in another season ----------
  const sel = document.getElementById("season-select");
  if (sel) {
    sel.addEventListener("change", () => {
      let section = sel.dataset.section || "";
      if (section.startsWith("players/")) section = ""; // the player may not exist in that season
      location.href = `/${sel.value}/${section}`;
    });
  }

  // ---------- Form length on the table ----------
  const formSel = document.getElementById("form-length");
  if (formSel) {
    const apply = () => {
      const n = formSel.value === "all" ? Infinity : Number(formSel.value);
      document.querySelectorAll(".form[data-results]").forEach((el) => {
        const all = el.dataset.results.split(" ").filter(Boolean);
        el.textContent = (n === Infinity ? all : all.slice(-n)).join(" ");
      });
      try { localStorage.setItem("formLength", formSel.value); } catch (e) { /* private mode */ }
    };
    try { const saved = localStorage.getItem("formLength"); if (saved) formSel.value = saved; } catch (e) { /* ignore */ }
    formSel.addEventListener("change", apply);
    apply();
  }

  // ---------- All columns on phones ----------
  const allCols = document.getElementById("all-cols");
  const leagueBox = document.getElementById("league-table");
  if (allCols && leagueBox) {
    allCols.addEventListener("change", () => leagueBox.classList.toggle("show-all", allCols.checked));
  }

  // ---------- Bump chart ----------
  const bump = document.getElementById("bump");
  const dataEl = document.getElementById("bump-data");
  if (bump && dataEl) {
    const { colours, default: defaults } = JSON.parse(dataEl.textContent);
    const groups = new Map([...bump.querySelectorAll("g.player")].map((g) => [g.dataset.name, g]));
    const chips = new Map([...document.querySelectorAll(".chip[data-name]")].map((c) => [c.dataset.name, c]));
    // Colour follows the player, never their rank: each highlighted player keeps their slot.
    const slots = new Map();

    function render() {
      for (const [name, g] of groups) {
        const slot = slots.get(name);
        const on = slot !== undefined;
        g.classList.toggle("on", on);
        if (on) {
          g.style.setProperty("--c", colours[slot]);
          g.parentNode.appendChild(g); // draw on top
        } else {
          g.style.removeProperty("--c");
        }
        const chip = chips.get(name);
        if (chip) {
          chip.setAttribute("aria-pressed", on ? "true" : "false");
          if (on) chip.style.setProperty("--c", colours[slot]);
          else chip.style.removeProperty("--c");
        }
      }
    }
    function toggle(name) {
      if (slots.has(name)) {
        slots.delete(name);
      } else {
        const used = new Set(slots.values());
        const free = colours.findIndex((_, i) => !used.has(i));
        if (free === -1) return; // max 8
        slots.set(name, free);
      }
      render();
    }
    function reset(list) {
      slots.clear();
      list.slice(0, colours.length).forEach((n, i) => slots.set(n, i));
      render();
    }
    for (const [name, g] of groups) {
      g.querySelectorAll(".hit, .label").forEach((el) => el.addEventListener("click", () => toggle(name)));
    }
    for (const [name, c] of chips) c.addEventListener("click", () => toggle(name));
    document.getElementById("chip-reset")?.addEventListener("click", () => reset(defaults));
    document.getElementById("chip-clear")?.addEventListener("click", () => reset([]));
    reset(defaults);
    // Start scrolled to the latest gameweeks
    const wrap = bump.closest(".scroll");
    if (wrap) wrap.scrollLeft = wrap.scrollWidth;
  }

  // ---------- Sortable tables: click a header to sort, click again to reverse ----------
  function cellValue(td) {
    const t = (td ? td.innerText : "").trim();
    if (!t) return null;                                   // blanks always sort last
    const num = t.replace(/[−–]/g, "-").replace(/[%↑]/g, "").replace(/^↓/, "-").replace(/,/g, "");
    if (/^-?\d+(\.\d+)?$/.test(num)) return Number(num);
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(t)) { const [d, m, y] = t.split("/"); return Number(y + m + d); }
    return t.toLowerCase();
  }
  document.querySelectorAll("table").forEach((table) => {
    if (table.matches(".facts, .grid-table") || !table.tHead || !table.tBodies[0]) return;
    const body = table.tBodies[0];
    const original = [...body.rows];                       // page-load order, kept for reference
    const heads = [...table.tHead.rows[0].cells];
    heads.forEach((th, col) => {
      if (!th.textContent.trim()) return;
      th.classList.add("sortable");
      th.tabIndex = 0;
      th.title = "Sort by " + th.textContent.trim();
      const sort = () => {
        const rows = [...body.rows];
        const vals = rows.map((r) => cellValue(r.cells[col]));
        const numeric = vals.every((v) => v === null || typeof v === "number");
        // First click: numbers high to low, text A to Z. Next click reverses.
        let dir = th.getAttribute("aria-sort") === "descending" ? "ascending"
          : th.getAttribute("aria-sort") === "ascending" ? "descending"
          : numeric ? "descending" : "ascending";
        const sign = dir === "ascending" ? 1 : -1;
        const keep = (r) => r.classList.contains("total") || /^TOTALS$/i.test((r.cells[0] || {}).innerText || "");
        const fixed = rows.filter(keep);
        const order = rows.filter((r) => !keep(r)).map((r) => ({ r, v: cellValue(r.cells[col]), i: original.indexOf(r) }));
        order.sort((a, b) => {
          if (a.v === null && b.v === null) return a.i - b.i;
          if (a.v === null) return 1;
          if (b.v === null) return -1;
          if (a.v < b.v) return -sign;
          if (a.v > b.v) return sign;
          return a.i - b.i;                                 // ties keep the page's own order
        });
        order.forEach(({ r }) => body.appendChild(r));
        fixed.forEach((r) => body.appendChild(r));          // totals row stays at the bottom
        heads.forEach((h) => h.removeAttribute("aria-sort"));
        th.setAttribute("aria-sort", dir);
      };
      th.addEventListener("click", sort);
      th.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); sort(); } });
    });
  });

  // ---------- Save image ----------
  async function deliver(canvas, filename) {
    const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
    const file = new File([blob], filename + ".png", { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [file] }) && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
      try { await navigator.share({ files: [file] }); return; } catch (e) { /* fall back to download */ }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename + ".png";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function svgToCanvas(svg) {
    // Copy the computed styles onto a clone so the image looks like the page.
    const clone = svg.cloneNode(true);
    const src = svg.querySelectorAll("*"), dst = clone.querySelectorAll("*");
    const props = ["fill", "stroke", "stroke-width", "opacity", "font-size", "font-weight", "font-family", "stroke-linejoin", "stroke-linecap"];
    src.forEach((el, i) => {
      const cs = getComputedStyle(el);
      props.forEach((p) => dst[i].style.setProperty(p, cs.getPropertyValue(p)));
    });
    clone.querySelectorAll(".hit").forEach((el) => el.remove());
    const w = svg.viewBox.baseVal.width, h = svg.viewBox.baseVal.height;
    const data = new XMLSerializer().serializeToString(clone);
    const img = new Image();
    const scale = 2;
    return new Promise((resolve, reject) => {
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = w * scale; c.height = h * scale;
        const ctx = c.getContext("2d");
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(c);
      };
      img.onerror = reject;
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(data);
    });
  }

  function tableToCanvas(container) {
    const table = container.querySelector("table");
    const rows = [...table.rows].map((tr) => [...tr.cells].map((td) => td.innerText.trim()));
    const title = container.dataset.title || document.title;
    const scale = 2, pad = 10, rowH = 26, titleH = 34;
    const font = '14px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    const bold = '600 14px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    const c = document.createElement("canvas");
    const ctx = c.getContext("2d");
    ctx.font = bold;
    const widths = rows[0].map((_, j) => Math.max(...rows.map((r) => ctx.measureText(r[j] || "").width)) + pad * 2);
    const W = widths.reduce((a, b) => a + b, 0) + pad * 2;
    const H = titleH + rows.length * rowH + pad * 2;
    c.width = W * scale; c.height = H * scale;
    ctx.scale(scale, scale);
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#191919"; ctx.font = '700 16px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.textBaseline = "middle";
    ctx.fillText(title, pad, pad + titleH / 2 - 4);
    const leftCols = new Set([1, rows[0].length - 1]); // name and form
    rows.forEach((r, i) => {
      const y = pad + titleH + i * rowH;
      if (i % 2 === 1) { ctx.fillStyle = "#f6f6f3"; ctx.fillRect(pad, y, W - pad * 2, rowH); }
      let x = pad;
      r.forEach((txt, j) => {
        ctx.font = i === 0 || j === 1 || j === r.length - 2 ? bold : font;
        ctx.fillStyle = i === 0 || j === 0 ? "#666666" : "#191919";
        if (leftCols.has(j)) { ctx.textAlign = "left"; ctx.fillText(txt, x + pad, y + rowH / 2); }
        else { ctx.textAlign = "right"; ctx.fillText(txt, x + widths[j] - pad, y + rowH / 2); }
        x += widths[j];
      });
    });
    return c;
  }

  document.querySelectorAll("button.save-img").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = document.querySelector(btn.dataset.target);
      if (!target) return;
      btn.disabled = true;
      try {
        const canvas = target.tagName.toLowerCase() === "svg" ? await svgToCanvas(target) : tableToCanvas(target);
        await deliver(canvas, btn.dataset.name || "tnf");
      } catch (err) {
        alert("Sorry, the image couldn't be made: " + err);
      } finally {
        btn.disabled = false;
      }
    });
  });
})();
