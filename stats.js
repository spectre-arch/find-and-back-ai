// =====================================================================
// Find and Back AI – "Reunited" counter in the hero (Part 10b)
// ---------------------------------------------------------------------
// Asks the database how many lost items have been handed back through the
// site (the reunited_count function in supabase/part10b-reunited.sql), then
// counts up to it and fills the ring toward the next milestone.
// It only ever gets one number: no names, items or places.
// Refreshes every minute while the page is open.
// =====================================================================
(function () {
  const countEl = document.getElementById("reunitedCount");
  const ringEl  = document.getElementById("reunitedRing");
  const nextEl  = document.getElementById("reunitedNext");
  const unitEl  = document.getElementById("reunitedUnit");
  if (!countEl || !ringEl) return;

  const RING = 2 * Math.PI * 52;          // circle length (r = 52 in the SVG)
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let shown = 0;                          // number currently on screen

  // 10, 25, 50, 100, 250, 500, 1000, then every 1000
  function nextMilestone(n) {
    for (const step of [10, 25, 50, 100, 250, 500, 1000]) if (n < step) return step;
    return Math.ceil((n + 1) / 1000) * 1000;
  }

  function show(n) {
    const goal = nextMilestone(n);
    ringEl.style.strokeDashoffset = String(RING * (1 - n / goal));
    unitEl.textContent = n === 1 ? "item" : "items";
    nextEl.textContent = n === 0
      ? "The first reunion could be yours"
      : `Next milestone: ${goal.toLocaleString()}`;

    if (reduceMotion || n === shown) { countEl.textContent = n.toLocaleString(); shown = n; return; }
    const from = shown, start = performance.now(), ms = 1200;
    function step(now) {
      const t = Math.min(1, (now - start) / ms);
      const eased = 1 - Math.pow(1 - t, 3);            // fast, then gently slows
      countEl.textContent = Math.round(from + (n - from) * eased).toLocaleString();
      if (t < 1) requestAnimationFrame(step); else shown = n;
    }
    requestAnimationFrame(step);
  }

  async function load() {
    if (typeof db === "undefined" || !db) { nextEl.textContent = "Counter offline"; return; }
    const { data, error } = await db.rpc("reunited_count");
    if (error || typeof data !== "number") { console.warn("Reunited counter:", error); return; }
    show(data);
  }

  ringEl.style.strokeDasharray = String(RING);
  ringEl.style.strokeDashoffset = String(RING);
  load();
  setInterval(load, 60 * 1000);
})();
