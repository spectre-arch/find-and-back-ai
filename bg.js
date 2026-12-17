// =====================================================================
// Find and Back AI – the animated background (pixel edges + radar),
// shared by index.html and my-reports.html
// =====================================================================

/* ===================== JS: the pixel border animation =====================
   Instead of random blinking, the blocks follow a smooth "noise" pattern
   (the same idea used to make natural-looking clouds and terrain in games).
   The pattern drifts slowly upward and changes shape over time, so the
   pixels form soft shapes that flow, like smoke made of blocks. */
const CELL = 8;          // size of one pixel block in px
const SPEED = 0.12;      // how fast the shapes drift (lower = slower)
const COLORS = ["#1c3a80", "#2f5fd0", "#4c8dff", "#8fb6ff", "#d6e4ff"]; // dark -> light
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---- Smooth noise: random values on a grid, blended smoothly between points ----
const perm = new Uint8Array(512);
for (let i = 0; i < 256; i++) perm[i] = i;
for (let i = 255; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
const rand = (x, y) => perm[(perm[x & 255] + y) & 511] / 255;
const smooth = t => t * t * (3 - 2 * t);
function noise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = smooth(x - xi), yf = smooth(y - yi);
  const top = rand(xi, yi)     + (rand(xi + 1, yi)     - rand(xi, yi))     * xf;
  const bot = rand(xi, yi + 1) + (rand(xi + 1, yi + 1) - rand(xi, yi + 1)) * xf;
  return top + (bot - top) * yf;   // 0..1
}

const edges = [...document.querySelectorAll(".pixel-edge")].map((canvas, i) => ({
  canvas, ctx: canvas.getContext("2d"), seed: i * 97   // different pattern on each side
}));

function resize() {
  for (const e of edges) {
    e.canvas.width = e.canvas.clientWidth;
    e.canvas.height = e.canvas.clientHeight;
  }
}

function draw(time) {
  const t = (time / 1000) * SPEED;
  for (const e of edges) {
    const { ctx, canvas } = e;
    const cols = Math.ceil(canvas.width / CELL), rows = Math.ceil(canvas.height / CELL);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    for (let c = 0; c < cols; c++) {
      const edge = 1 - c / cols;                       // 1 at the outer edge, 0 inside
      for (let r = 0; r < rows; r++) {
        // Two layers of noise: big slow shapes + small detail, both drifting upward
        const n = 0.7 * noise(c * 0.22 + e.seed, r * 0.07 + t * 3)
                + 0.3 * noise(c * 0.5 + e.seed + 50, r * 0.18 - t * 2);

        // A block shows when the noise is higher than a threshold.
        // The threshold is low at the outer edge (many blocks) and high inside (few blocks).
        const threshold = 0.95 - edge * 0.55;
        const v = (n - threshold) / 0.3;              // how far above the threshold
        if (v <= 0) continue;

        const strength = Math.min(1, v);
        ctx.globalAlpha = 0.15 + strength * 0.55;      // soft fade at the shape's outline
        ctx.fillStyle = COLORS[Math.min(COLORS.length - 1, Math.floor(Math.pow(strength, 1.6) * COLORS.length))]; // light blues only at the brightest spots
        ctx.fillRect(c * CELL, r * CELL, CELL - 1, CELL - 1);   // -1 leaves a gap between blocks
      }
    }
  }
  if (!reduceMotion) requestAnimationFrame(draw);
}

resize();
requestAnimationFrame(draw);   // with reduced motion this draws one still frame
window.addEventListener("resize", () => { resize(); if (reduceMotion) requestAnimationFrame(draw); });

/* ===================== JS: the background radar =====================
   Draws rings and cross lines from the centre of the screen, then a beam
   that rotates around it. Small "blips" glow when the beam passes over them
   and slowly fade, like items being picked up on a radar. */
(() => {
  const canvas = document.getElementById("radar");
  const ctx = canvas.getContext("2d");
  const ROTATION_SECONDS = 8;     // time for one full turn of the beam
  const RING_GAP = 140;           // distance between rings in px
  const BLIP_COUNT = 14;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let w, h, cx, cy, radius, blips = [];

  function setup() {
    const dpr = window.devicePixelRatio || 1;      // keeps lines sharp on retina screens
    w = window.innerWidth; h = window.innerHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx = w / 2; cy = h / 2;
    radius = Math.hypot(cx, cy);                   // reaches the corners of the screen
    // Random blips: an angle and a distance from the centre
    blips = Array.from({ length: BLIP_COUNT }, () => ({
      angle: Math.random() * Math.PI * 2,
      dist: RING_GAP * 0.6 + Math.random() * (radius - RING_GAP),
      size: 2 + Math.random() * 2.5
    }));
  }

  function draw(time) {
    const sweep = ((time / 1000) / ROTATION_SECONDS) * Math.PI * 2 % (Math.PI * 2);
    ctx.clearRect(0, 0, w, h);

    // 1. Rings
    ctx.strokeStyle = "rgba(76, 141, 255, 0.07)";
    ctx.lineWidth = 1;
    for (let r = RING_GAP; r < radius; r += RING_GAP) {
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
    }

    // 2. Cross lines through the centre
    ctx.beginPath();
    ctx.moveTo(0, cy); ctx.lineTo(w, cy);
    ctx.moveTo(cx, 0); ctx.lineTo(cx, h);
    ctx.stroke();

    // 3. The beam: a cone of light that fades out behind the leading edge
    const beam = ctx.createConicGradient(sweep - Math.PI / 2.2, cx, cy);
    const span = (1 / 2.2) / 2;                       // the beam's width as a fraction of a full turn
    beam.addColorStop(0, "rgba(76, 141, 255, 0)");    // faded tail
    beam.addColorStop(span, "rgba(76, 141, 255, 0.08)"); // brightest at the leading edge
    beam.addColorStop(Math.min(1, span + 0.001), "rgba(76, 141, 255, 0)");
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, radius, sweep - Math.PI / 2.2, sweep);   // about 80 degrees wide
    ctx.closePath();
    ctx.fill();

    // 4. Bright leading line of the beam
    ctx.strokeStyle = "rgba(143, 182, 255, 0.25)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(sweep) * radius, cy + Math.sin(sweep) * radius);
    ctx.stroke();

    // 5. Blips: brightest right after the beam passes, fading over one turn
    for (const b of blips) {
      const since = ((sweep - b.angle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
      const glow = 1 - since / (Math.PI * 2);       // 1 just hit, 0 a full turn later
      if (glow < 0.05) continue;
      const x = cx + Math.cos(b.angle) * b.dist, y = cy + Math.sin(b.angle) * b.dist;
      ctx.fillStyle = `rgba(143, 182, 255, ${0.6 * glow * glow})`;
      ctx.beginPath(); ctx.arc(x, y, b.size, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(76, 141, 255, ${0.3 * glow * glow})`;   // ripple ring
      ctx.beginPath(); ctx.arc(x, y, b.size + (1 - glow) * 18, 0, Math.PI * 2); ctx.stroke();
    }

    if (!reduceMotion) requestAnimationFrame(draw);
  }

  setup();
  requestAnimationFrame(draw);
  window.addEventListener("resize", () => { setup(); if (reduceMotion) requestAnimationFrame(draw); });
})();
