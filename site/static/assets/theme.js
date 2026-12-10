// Theme switcher: the standard look, or a retro teletext look.
// Loaded in <head> (not deferred) so the saved theme is applied before the page paints.
(function () {
  "use strict";
  const KEY = "theme";
  const root = document.documentElement;

  function saved() {
    try { return localStorage.getItem(KEY); } catch (e) { return null; } // private mode
  }
  function apply(theme) {
    if (theme === "teletext") root.setAttribute("data-theme", "teletext");
    else root.removeAttribute("data-theme");
  }
  apply(saved());

  // Teletext page number for each section, shown in the header strip.
  function pageNumber() {
    const p = location.pathname;
    const rules = [[/\/enter\//, 199], [/\/all-time\//, 160], [/\/partners\//, 150], [/\/players\//, 145],
      [/\/stats\//, 140], [/\/chart\//, 130], [/\/results\//, 120]];
    for (const [re, n] of rules) if (re.test(p)) return n;
    return 100;
  }

  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const two = (n) => String(n).padStart(2, "0");
  let timer = null;

  function tick(strip) {
    const d = new Date();
    strip.querySelector(".ttx-clock").textContent =
      `${DAYS[d.getDay()]} ${two(d.getDate())} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}/${two(d.getSeconds())}`;
  }

  function startStrip() {
    const strip = document.querySelector(".ttx-strip");
    if (!strip) return;
    const isOn = root.getAttribute("data-theme") === "teletext";
    if (isOn && !timer) {
      strip.querySelector(".ttx-page").textContent = "P" + pageNumber();
      tick(strip);
      timer = setInterval(() => tick(strip), 1000);
    } else if (!isOn && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const btn = document.getElementById("theme-toggle");
    const sync = () => {
      const isOn = root.getAttribute("data-theme") === "teletext";
      if (btn) {
        btn.setAttribute("aria-pressed", isOn ? "true" : "false");
        btn.title = isOn ? "Switch back to the standard look" : "Switch to the teletext look";
      }
      startStrip();
    };
    if (btn) {
      btn.addEventListener("click", () => {
        const next = root.getAttribute("data-theme") === "teletext" ? "standard" : "teletext";
        apply(next);
        try { localStorage.setItem(KEY, next); } catch (e) { /* private mode */ }
        sync();
      });
    }
    sync();
  });
})();
