// The field: every person-named street from the drawn cities on one canvas.
//   map, 2D — explore: every street from ten cities on one flat map; hover to
//             read who a street is named after, pick a city below.
//   map, 3D — compare: men's streets form the base layer; women's streets float
//             above as one pink layer that a slider fans out into ten city layers
//             (setSplit). Even all ten together stay thin next to the blue base.
//             Drag to turn; looking straight down folds everything back into 2D.
//   stack   — every street lifted off the map and lined up, men → other → women
// Opening: the streets arrive as the two gender layers in 3D, colour washes in,
// then the layers fold together into the flat map. Skipped with reduced motion.
//
// 3D is an orthographic camera: each city is a flat plane at its own height,
// and an orthographic view of a plane is an affine map, so every street keeps
// its cached Path2D and is drawn with one setTransform.
import { buildHitIndex } from "../data.js";
import { token, tokenNum, ms, fitCanvas, tween, onResize, onPrefsChange, reducedMotion, easeInOut } from "../util.js";
import { streetTooltip } from "./tooltip.js";

const ORDER = { man: 0, other: 1, woman: 2 };
const group = (g) => (g === "man" || g === "woman" ? g : "other");
const HL = {
  all: { man: 1, woman: 1, other: 1 },
  woman: { man: 0.12, woman: 1.15, other: 0.12 },
  man: { man: 1.9, woman: 0.1, other: 0.12 },
};
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function createField({ canvas, tooltipEl, cities, pctWomen = {}, onPin, onCamera }) {
  // ---- flatten all streets, men first so women are drawn on top ----
  const streets = [];
  for (const c of cities) for (const s of c.streets) streets.push({ ...s, city: c.id, cityName: c.name, grp: group(s.gender) });
  streets.sort((a, b) => ORDER[a.grp] - ORDER[b.grp]);
  streets.forEach((s, i) => (s.i = i));
  const N = streets.length;
  const hits = new Map(cities.map((c) => [c.id, buildHitIndex(streets.filter((s) => s.city === c.id).map((s) => ({ ...s, idx: s.i })))]));
  const byPerson = new Map();
  for (const s of streets) if (s.qid) (byPerson.get(s.qid) ?? byPerson.set(s.qid, []).get(s.qid)).push(s.i);

  const bounds = new Map(cities.map((c) => [c.id, c.bounds]));

  // ---- 3D camera ----
  // tilt: lean back from top-down (rad) · spin: turn around the vertical (rad)
  // spread: distance between city sheets (share of the stage). Sheets only lift
  // apart as the view tilts, so a top-down view is always the flat map.
  const MAX_SPREAD = 0.1, DEFAULT_SPREAD = 0.055;
  let NAMES_W = 140; // px kept free on the left for the 3D city names (set in layout())
  const VIEW3D = { tilt: 0.95, spin: -0.3 };   // where the slider takes a flat map
  const SNAP = 0.2;                             // tilt below this snaps back to the map
  // dim: 0 = the 2D map, 1 = 3D layers. Kept apart from tilt so a 3D view seen
  // from straight above stays 3D; only choosing 2D folds the layers back.
  // zoom: the viewer's own zoom in 3D (1 = fit the whole stack)
  const ZOOM_MIN = 0.6, ZOOM_MAX = 4, FIT = 1.2;
  const cam = { tilt: 0, spin: 0, spread: DEFAULT_SPREAD, dim: 0, zoom: 1 }, camFrom = { ...cam }, camTo = { ...cam };
  const flat = () => cam.tilt === 0 && cam.spin === 0 && cam.dim === 0;
  const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
  const lift = () => cam.dim;                                         // 0 2D … 1 3D
  const depth = () => lift();                                         // how far apart the layers look
  // 3D layer heights, in steps: men 0, women BASE (together) … BASE + 9·STEP (split by city)
  // grey (every street) sits GREY steps below the men's layer
  const GREY = 2.0, BASE = 2.4, STEP = 0.34, HMAX = GREY + BASE + (cities.length - 1) * STEP, GAP = 0.2;
  let split = 0; // 0 = women's streets in one layer · 1 = one layer per city
  const lerpCam = (a, b, t) => ({ tilt: a.tilt + (b.tilt - a.tilt) * t, spin: a.spin + (b.spin - a.spin) * t,
    spread: a.spread + (b.spread - a.spread) * t, dim: (a.dim ?? 0) + ((b.dim ?? 0) - (a.dim ?? 0)) * t,
    zoom: (a.zoom ?? 1) + ((b.zoom ?? 1) - (a.zoom ?? 1)) * t });
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a)); // shortest way back to north-up

  // sheets ordered by share of women's streets (the site's 30-city figures, so the
  // labels match the thumbnails): fewest at the bottom, most on top
  const share = new Map(cities.map((c) => {
    const n = c.streets.length || 1;
    return [c.id, pctWomen[c.id] != null ? pctWomen[c.id] / 100 : c.streets.filter((x) => x.gender === "woman").length / n];
  }));
  const rank = new Map([...cities].sort((a, b) => share.get(a.id) - share.get(b.id)).map((c, i) => [c.id, i]));
  const level = (cityId) => rank.get(cityId) - (cities.length - 1) / 2;
  // 3D draw order: men, other, then women city by city from the bottom sheet up
  const order3d = [...streets].sort((a, b) => ORDER[a.grp] - ORDER[b.grp] ||
    (a.grp === "woman" ? rank.get(a.city) - rank.get(b.city) : 0));
  let drop = null; // during the opening: per-city height offset and fade, by city id

  // per-street render state: scale, tx, ty, colour alpha, ghost alpha
  const cur = new Float32Array(N * 5), from = new Float32Array(N * 5), to = new Float32Array(N * 5);
  const state = { view: "map", city: null, hl: "all", noMap: false, focus: null };
  let size, colors, grid = null, animating = false, cancel = () => {}, hover = null, pinned = null;
  let intro = null; // { t0, dur } while the opening sequence runs
  let pending = true; // nothing is drawn until the opening sequence starts
  const tip = streetTooltip(tooltipEl, { onClose: () => unpin() });
  const figure = canvas.parentElement;

  function readColors() {
    colors = {
      man: token("--man"), woman: token("--woman"), other: token("--unknown"), neutral: token("--neutral-line"),
      ink: token("--ink"), paper: token("--paper"), paperRaised: token("--paper-raised"), rule: token("--rule"), frame: token("--frame"), blend: token("--blend") || "source-over",
      aMan: tokenNum("--alpha-man") * 2.4, aW: tokenNum("--alpha-woman") * 0.9, aO: tokenNum("--alpha-other"),
    };
  }
  const baseAlpha = (g) => (g === "man" ? colors.aMan : g === "woman" ? colors.aW : colors.aO);
  const visible = (s) => !state.noMap && (!state.city || s.city === state.city);
  const hoverable = (s) => visible(s) && (state.hl === "all" || s.grp === state.hl) && (!state.focus || s.qid === state.focus);

  // ---- targets ----
  function stackLayout() {
    const { w, h } = size;
    const shown = streets.filter((s) => visible(s) && s.grp !== "other");
    const groups = [];
    for (const s of shown) {
      if (!groups.length || groups.at(-1).g !== s.grp) groups.push({ g: s.grp, items: [] });
      groups.at(-1).items.push(s);
    }
    const pad = Math.min(w, h) * 0.04, W = w - 2 * pad, H = h - 2 * pad;
    const gapRows = 1;
    let cols = Math.max(4, Math.floor(Math.sqrt(shown.length * W / H)));
    const rowsFor = (c) => groups.reduce((r, g) => r + Math.ceil(g.items.length / c), 0) + (groups.length - 1) * gapRows;
    while (rowsFor(cols) * (W / cols) > H) cols++;
    const cell = W / cols;
    const ox = pad + (W - cols * cell) / 2;
    const oy = pad + (H - rowsFor(cols) * cell) / 2;
    const pos = new Map(), lookup = new Map();
    let row = 0;
    for (const g of groups) {
      g.items.forEach((s, k) => {
        const c = k % cols, r = row + Math.floor(k / cols);
        pos.set(s.i, { x: ox + (c + 0.5) * cell, y: oy + (r + 0.5) * cell });
        lookup.set(r * cols + c, s.i);
      });
      row += Math.ceil(g.items.length / cols) + gapRows;
    }
    return { cell, cols, pos, lookup, ox, oy };
  }

  /**
   * Each whole city is scaled as large as it fits in the stage (keeping its
   * shape), so cities end up different sizes but none is cut off.
   */
  function fit(cityId) {
    const [x0, y0, x1, y1] = bounds.get(cityId);
    const pad = 0.97;
    const k = Math.min((size.w * pad) / Math.max(x1 - x0, 1e-4), (size.h * pad) / Math.max(y1 - y0, 1e-4));
    return { k, tx: size.w / 2 - ((x0 + x1) / 2) * k, ty: size.h / 2 - ((y0 + y1) / 2) * k };
  }

  function computeTargets() {
    const { w, h } = size;
    const cx = w / 2, cy = h / 2;
    const fits = new Map(cities.map((c) => [c.id, fit(c.id)]));
    grid = state.view === "stack" ? stackLayout() : null;
    const hl = HL[state.hl];
    for (const s of streets) {
      const o = s.i * 5;
      const on = visible(s) && !(state.view === "stack" && s.grp === "other");
      let mult = hl[s.grp];
      if (state.focus) mult = s.qid === state.focus ? 2.4 : 0.1;
      const F = fits.get(s.city);
      let k = F.k, tx = F.tx, ty = F.ty, a, ghost;
      if (state.view !== "stack") {
        a = on ? Math.min(1, baseAlpha(s.grp) * mult) : 0;
        ghost = on ? 0 : 0.06;
      } else {
        a = on ? Math.min(1, 0.85 * mult) : 0;
        ghost = 0;
        if (on) {
          const [x0, y0, x1, y1] = s.bbox, p = grid.pos.get(s.i);
          k = (grid.cell * 0.8) / Math.max(x1 - x0, y1 - y0, 1e-4);
          tx = p.x - ((x0 + x1) / 2) * k; ty = p.y - ((y0 + y1) / 2) * k;
        } else { // fade out in place
          k = cur[o] || F.k; tx = cur[o + 1] || F.tx; ty = cur[o + 2] || F.ty;
        }
      }
      to[o] = k; to[o + 1] = tx; to[o + 2] = ty; to[o + 3] = a; to[o + 4] = ghost;
    }
  }

  // ---- drawing ----
  // While nothing moves, the finished scene is cached so hovering only redraws one street.
  const cache = document.createElement("canvas");
  let cacheValid = false;

  /** Colour of a group at intro time t (ms): neutral first, then its own colour. */
  function introMix(t) {
    // [start, end] of each group's colour wash, in ms
    const wash = { man: [1900, 2900], other: [1900, 2900], woman: [2600, 3700] };
    const out = {};
    for (const g of ["man", "other", "woman"]) out[g] = easeInOut(clamp01((t - wash[g][0]) / (wash[g][1] - wash[g][0])));
    return out;
  }

  /** Affine canvas transform for a street (scale k, offset tx/ty) seen through the camera. */
  // 3D layers: men's streets below, women's above (several-people streets stay on the map plane)
  const LAYER = { man: -0.5, other: 0, woman: 0.5 };
  function M(k, tx, ty, cityId, grp) {
    if (flat() && !drop) return [k, 0, 0, k, tx, ty];
    const { w, h } = size, S = Math.min(w, h);
    // leave a column on the left for the city names while the sheets are apart
    // in 3D (not the opening) leave a column on the left for the city names
    const top = 0, gap = drop ? 0 : NAMES_W * depth();
    const cx = w / 2, cy = h / 2, ox = cx + gap / 2;
    const ca = Math.cos(cam.spin), sa = Math.sin(cam.spin), ct = Math.cos(cam.tilt), st = Math.sin(cam.tilt);
    // shrink as the stack opens up so the whole stack stays on the stage
    // (sheets and the gaps between them shrink together)
    const L = lift();
    // sized for the fully split stack, so moving the slider never rescales the view
    const fitH = ((h - top) * 0.92) / (S * (1.2 * Math.abs(ct) + HMAX * GAP * L * st));
    const fitW = (w - gap) * 0.95 / (S * 1.45);
    // FIT: the starting 3D size (a little larger than "everything just fits"); zoom: the viewer's own
    const Z = (1 - L * (1 - Math.min(1, fitH, fitW))) * (1 + ((cam.zoom ?? 1) * FIT - 1) * L);
    const kk = k * Z, u0 = (tx - cx) * Z, v0 = (ty - cy) * Z;
    // vertical gap per unit of spread: use the stage's spare height (tall phone
    // stages get roomier gaps), never less than the sheets' own scale
    const free = (h - top) * 0.92 - 1.2 * S * Z * Math.abs(ct);
    const unit = st > 0.05 ? Math.min(3 * S * Z, Math.max(S * Z, free / (HMAX * GAP * st))) : S * Z;
    // men at the bottom (0); women one step up, fanning out city by city with the slider
    // grey (all streets) at the bottom, men above it, women above them
    // a picked city keeps its women's streets on one layer, right where the combined layer sits
    const fan = state.city ? 0 : split;
    const idx = grp === "woman" ? BASE + fan * STEP * (cityId ? rank.get(cityId) : 0) : grp === "all" ? -GREY : 0;
    const top_ = BASE + fan * STEP * (cities.length - 1); // current top of the stack
    let z = (idx - (top_ - GREY) / 2) * GAP * L * unit;     // keep the whole stack centred
    if (drop && cityId) z += drop.get(cityId).lift * S;
    return [kk * ca, kk * sa * ct, -kk * sa, kk * ca * ct,
            ox + u0 * ca - v0 * sa, cy + (u0 * sa + v0 * ca) * ct - z * st];
  }
  const setT = (ctx, dpr, m) => ctx.setTransform(dpr * m[0], dpr * m[1], dpr * m[2], dpr * m[3], dpr * m[4], dpr * m[5]);

  /** Corners of a layer's sheet on screen. Every sheet is the same size (the
   *  footprint of all ten cities), whichever city is picked. */
  function sheetQuad(grp, cityId = null) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of cities) {
      const F = fit(c.id), [a, b, cc, d] = bounds.get(c.id);
      x0 = Math.min(x0, F.tx + a * F.k); x1 = Math.max(x1, F.tx + cc * F.k);
      y0 = Math.min(y0, F.ty + b * F.k); y1 = Math.max(y1, F.ty + d * F.k);
    }
    if (!isFinite(x0)) { x0 = 0; y0 = 0; x1 = size.w; y1 = size.h; }
    const px = (x1 - x0) * 0.04, py = (y1 - y0) * 0.04, m = M(1, 0, 0, cityId, grp);
    return [[x0 - px, y0 - py], [x1 + px, y0 - py], [x1 + px, y1 + py], [x0 - px, y1 + py]]
      .map(([u, v]) => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]]);
  }

  /** A faint outline marking each layer (clear, like stacked transparency film). */
  function drawSheet(ctx, dpr, grp, cityId = null, weight = 1) {
    const amt = depth() * weight;
    if (amt < 0.02 || grp === "other") return;
    const q = sheetQuad(grp, cityId);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.beginPath(); q.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
    // no fill: every layer stays see-through, so a top view shows them all overlapped
    // quiet outlines: the streets carry the colour, the sheets only hold them
    ctx.globalAlpha = amt * (grp === "woman" ? (cityId ? 0.14 : 0.22) : 0.9);
    ctx.strokeStyle = grp === "woman" ? colors.woman : colors.rule; ctx.lineWidth = 1; ctx.stroke();
    ctx.globalCompositeOperation = colors.blend;
  }

  function draw() {
    const { ctx, w, h, dpr } = size;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);
    if (pending) return;
    if (!animating && !intro && !moving && cacheValid) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(cache, 0, 0);
      drawHover(ctx, dpr);
      return;
    }
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.globalCompositeOperation = colors.blend;
    const it = intro ? performance.now() - intro.t0 : null;
    const mix = it != null ? introMix(it) : null;
    const mixStyle = mix && Object.fromEntries(Object.entries(mix).map(([g, m]) => [g, lerpHex(colors.neutral, colors[g], m)]));
    const neutralA = 0.2;
    let lastStyle = null, lastGrp = null;
    const dep = depth(), sheets = dep >= 0.02;
    let lastCity = null;
    // 3D base: every street shown, in grey, on its own layer under the blue
    if (sheets) {
      drawSheet(ctx, dpr, "all");
      ctx.strokeStyle = lastStyle = colors.neutral;
      for (const s of streets) {
        const o = s.i * 5;
        if (!visible(s) || cur[o + 3] < 0.003) continue;
        const k = cur[o], mt = M(k, cur[o + 1], cur[o + 2], s.city, "all");
        setT(ctx, dpr, mt);
        ctx.globalAlpha = dep * 0.22 * (drop ? drop.get(s.city).fade : 1);
        ctx.lineWidth = 0.7 / (Math.hypot(mt[0], mt[2]) || k);
        ctx.stroke(s.path);
      }
    }
    for (const s of sheets ? order3d : streets) { // bottom layer first: men, then women city by city
      if (sheets && s.grp !== lastGrp) {
        // one sheet for the women together, fading as they split into city sheets
        // women: one combined sheet, fading as it splits into city sheets (a picked city: always one sheet)
        drawSheet(ctx, dpr, s.grp, null, s.grp === "woman" && !state.city ? 1 - split : 1);
        lastGrp = s.grp; lastStyle = null;
      }
      if (sheets && s.grp === "woman" && s.city !== lastCity) {
        if (split > 0.02 && !state.city && visible(s)) drawSheet(ctx, dpr, "woman", s.city, split);
        lastCity = s.city; lastStyle = null;
      }
      const o = s.i * 5;
      let a = cur[o + 3];
      const g = cur[o + 4] * (1 - lift()); // in 3D a picked city stands alone
      let style = colors[s.grp];
      if (it != null) { // each city drops in as a sheet, then the colour washes in
        const m = mix[s.grp];
        a = drop.get(s.city).fade * (neutralA + (a - neutralA) * m);
        style = mixStyle[s.grp];
      }
      if (s.grp === "other") a *= 1 - dep; // 3D compares men and women only
      if (a < 0.003 && g < 0.003) continue;
      const k = cur[o];
      const mt = M(k, cur[o + 1], cur[o + 2], s.city, s.grp);
      setT(ctx, dpr, mt);
      const kk = Math.hypot(mt[0], mt[2]) || k; // on-screen scale, so lines keep their pixel width
      if (g >= 0.003) {
        if (lastStyle !== colors.neutral) { ctx.strokeStyle = lastStyle = colors.neutral; }
        ctx.globalAlpha = g; ctx.lineWidth = 0.6 / kk; ctx.stroke(s.path);
      }
      if (a >= 0.003) {
        if (lastStyle !== style) { ctx.strokeStyle = lastStyle = style; }
        ctx.globalAlpha = Math.min(1, a);
        const focused = state.focus && s.qid === state.focus;
        ctx.lineWidth = (focused ? 2.2 : state.view === "stack" ? 1.3 : s.grp === "woman" ? 0.95 : 0.75) / kk;
        ctx.stroke(s.path);
      }
    }
    ctx.globalAlpha = 1;
    if (!animating && !intro && !moving) {
      cache.width = canvas.width; cache.height = canvas.height;
      cache.getContext("2d").drawImage(canvas, 0, 0);
      cacheValid = true;
    }
    drawHover(ctx, dpr);
  }

  function strokeStreet(ctx, dpr, i, width, halo) {
    const s = streets[i], o = i * 5;
    if (cur[o + 3] < 0.003) return;
    const mt = M(cur[o], cur[o + 1], cur[o + 2], s.city, s.grp);
    setT(ctx, dpr, mt);
    const k = Math.hypot(mt[0], mt[2]) || cur[o];
    if (halo) { ctx.strokeStyle = colors.paper; ctx.lineWidth = (width + 3) / k; ctx.stroke(s.path); }
    ctx.strokeStyle = colors[s.grp]; ctx.lineWidth = width / k; ctx.stroke(s.path);
  }
  function drawHover(ctx, dpr) {
    const i = pinned ?? hover;
    if (i == null) return;
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    // the same person's other streets light up too (in every city shown)
    const q = streets[i].qid;
    if (q) for (const j of byPerson.get(q)) if (j !== i && visible(streets[j])) strokeStreet(ctx, dpr, j, 1.4, true);
    strokeStreet(ctx, dpr, i, 2.4, true);
  }

  function animate(dur) {
    cancel();
    cacheValid = false;
    from.set(cur);
    computeTargets();
    // the stacked grid is always seen flat; the map keeps whatever view it had
    if (state.view === "stack") cam.spin = wrap(cam.spin);
    Object.assign(camFrom, cam);
    Object.assign(camTo, state.view === "stack" ? { ...cam, tilt: 0, spin: 0, dim: 0, zoom: 1 } : cam);
    animating = true;
    const n = N;
    cancel = tween(dur, (t) => {
      Object.assign(cam, lerpCam(camFrom, camTo, t));
      for (let i = 0; i < n; i++) {
        // gentle wave: later streets start a little later
        const d = Math.min(1, Math.max(0, t * 1.3 - (i / n) * 0.3));
        const o = i * 5;
        for (let j = 0; j < 5; j++) cur[o + j] = from[o + j] + (to[o + j] - from[o + j]) * d;
      }
      draw();
    }, () => { animating = false; Object.assign(cam, camTo); draw(); report(); });
  }

  function layout() {
    size = fitCanvas(canvas);
    NAMES_W = size.w < 520 ? 128 : 150; // matches .layer-names in main.css (plus a little air)
    cacheValid = false;
    computeTargets();
    cur.set(to);
    draw();
  }

  // ---- hover / tap ----
  function pick(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const x = clientX - r.left, y = clientY - r.top;
    if (animating || intro || moving) return { idx: null, x, y };
    // 3D is for the shape of the whole; street names are read on the flat map
    if (state.view === "map" && cam.dim > 0) return { idx: null, x, y };
    const ok = (i) => hoverable(streets[i]);
    if (state.view !== "stack") {
      let best = null, bd = Infinity;
      for (const c of cities) {
        if (!visible({ city: c.id })) continue;
        const F = fit(c.id), [a, b, cc, d, e, f] = M(F.k, F.tx, F.ty, c.id);
        const det = a * d - b * cc;
        if (Math.abs(det) < 1e-9) continue;
        // screen -> the city's own (flat) coordinates
        const X = x - e, Y = y - f;
        const nx = (d * X - cc * Y) / det, ny = (-b * X + a * Y) / det;
        const scale = Math.sqrt(Math.abs(det)); // average on-screen scale
        const [idx, d2] = hits.get(c.id).nearestD(nx, ny, 7 / scale, ok);
        const px = d2 * scale * scale; // compare cities in screen pixels
        if (idx != null && px < bd) { bd = px; best = idx; }
      }
      return { idx: best, x, y };
    }
    const c = Math.floor((x - grid.ox) / grid.cell), rr = Math.floor((y - grid.oy) / grid.cell);
    if (c < 0 || c >= grid.cols || rr < 0) return { idx: null, x, y };
    const idx = grid.lookup.get(rr * grid.cols + c) ?? null;
    return { idx: idx != null && ok(idx) ? idx : null, x, y };
  }
  function others(i) {
    const s = streets[i];
    if (!s.qid) return [];
    return byPerson.get(s.qid).filter((j) => j !== i).map((j) => streets[j]);
  }
  function showTip(i, x, y, pin) {
    const fr = figure.getBoundingClientRect(), cr = canvas.getBoundingClientRect();
    tip.show(streets[i], others(i), x + cr.left - fr.left, y + cr.top - fr.top, fr, pin);
  }
  function hoverAt(cx, cy) {
    if (pinned != null) return;
    const p = pick(cx, cy);
    if (p.idx == null) return clearHover();
    if (p.idx !== hover) { hover = p.idx; draw(); }
    showTip(p.idx, p.x, p.y, false);
  }
  function clearHover() { if (hover != null) { hover = null; if (!animating) draw(); } if (pinned == null) tip.hide(); }
  function unpin() { if (pinned == null) return; pinned = null; tip.hide(); draw(); onPin?.(null); }

  // ---- drag to tilt and turn (map view) ----
  let moving = false, drag = null, dragged = false, cancelCam = () => {};
  const report = () => {
    if (cam.dim > 0) { unpin(); clearHover(); }
    onCamera?.({ flat: cam.dim < 0.5, spread: cam.spread, max: MAX_SPREAD });
  };

  /** Move the camera on its own (streets stay put). */
  function moveCam(target, dur, done) {
    cancelCam();
    Object.assign(camFrom, cam);
    moving = true; cacheValid = false;
    cancelCam = tween(dur, (t) => { Object.assign(cam, lerpCam(camFrom, { ...cam, ...target }, t)); cacheValid = false; draw(); },
      () => { Object.assign(cam, { ...camFrom, ...target }); moving = false; cacheValid = false; draw(); report(); done?.(); });
  }
  /** Back to the flat, north-up map, with the shortest (small) turn. */
  function toMap(dur = ms("--t-move")) { cam.spin = wrap(cam.spin); moveCam({ tilt: 0, spin: 0, dim: 0, zoom: 1 }, dur); }

  // ---- zoom (3D only): wheel / trackpad pinch, two-finger pinch, and the +/− buttons ----
  const clampZoom = (z) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
  function setZoom(z) { cam.zoom = clampZoom(z); cacheValid = false; draw(); }
  canvas.addEventListener("wheel", (e) => {
    if (state.view !== "map" || cam.dim < 1 || moving || intro) return; // 2D: let the page scroll
    e.preventDefault();
    cancelCam(); moving = false;
    setZoom(cam.zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
  }, { passive: false });
  const touches = new Map();
  let pinch = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size === 2 && cam.dim >= 1) {
      const [a, b] = [...touches.values()];
      pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), zoom: cam.zoom };
      drag = null; // two fingers zoom; they don't turn
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && touches.size === 2) {
      const [a, b] = [...touches.values()];
      setZoom(pinch.zoom * Math.hypot(a[0] - b[0], a[1] - b[1]) / (pinch.d || 1));
    }
  });
  const lift_ = (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
  canvas.addEventListener("pointerup", lift_);
  canvas.addEventListener("pointercancel", lift_);

  canvas.addEventListener("pointerdown", (e) => {
    if (state.view !== "map" || intro || animating) return;
    cancelCam(); moving = false;
    drag = { x: e.clientX, y: e.clientY, spin: cam.spin, tilt: cam.tilt, dim: cam.dim, id: e.pointerId };
    dragged = false;
  });
  const endDrag = () => {
    if (!drag) return;
    const was = dragged;
    drag = null;
    if (!was) return;
    if (cam.dim >= 1) return report(); // in 3D every angle stays 3D, top view included
    // dragged from the 2D map: a small tilt falls back to 2D, a real one opens 3D
    if (cam.tilt < SNAP) toMap(ms("--t-fade"));
    else moveCam({ tilt: Math.max(cam.tilt, 0.6), dim: 1 }, ms("--t-fade"));
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("lostpointercapture", endDrag);

  canvas.addEventListener("pointermove", (e) => {
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!dragged && Math.abs(dx) + Math.abs(dy) > 5) {
        dragged = true;
        canvas.setPointerCapture?.(drag.id);
        if (cam.spread < 0.005) cam.spread = DEFAULT_SPREAD; // tilting a flat map opens the sheets
      }
      if (dragged) {
        // from 2D: only pulling down does anything (it tilts the map into 3D); in 3D, turn freely
        if (drag.dim >= 1) cam.spin = drag.spin + dx * 0.006;
        cam.tilt = Math.max(0, Math.min(1.25, drag.tilt + (drag.dim >= 1 ? dy : Math.max(0, dy)) * 0.006));
        if (drag.dim < 1) cam.dim = smooth(0.06, 0.55, cam.tilt);     // from 2D: the layers open as it tilts
        clearHover(); cacheValid = false; draw();
        report();
        return;
      }
    }
    if (e.pointerType !== "mouse") return;
    hoverAt(e.clientX, e.clientY);
  });
  canvas.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") clearHover(); });
  canvas.addEventListener("click", (e) => {
    if (intro) return skipIntro();
    if (dragged) { dragged = false; return; }
    const p = pick(e.clientX, e.clientY);
    if (p.idx == null) return unpin();
    pinned = p.idx; hover = null;
    draw();
    showTip(p.idx, p.x, p.y, true);
    onPin?.(streets[p.idx]);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") unpin(); });

  // ---- intro ----
  let introDone = () => {};
  function skipIntro() {
    if (!intro) return;
    intro = null;
    drop = null;
    Object.assign(cam, { tilt: 0, spin: 0, spread: DEFAULT_SPREAD, dim: 0, zoom: 1 });
    cacheValid = false;
    draw();
    introDone();
  }
  function runIntro(hooks = {}) {
    return new Promise((resolve) => {
      introDone = () => { hooks.done?.(); resolve(); };
      pending = false;
      if (reducedMotion()) { hooks.women?.(0); introDone(); draw(); return; }
      // 0 – 2.2 s   cities drop in, one sheet at a time, into a turning 3D stack
      // 1.9 – 3.7 s colour washes in: men, then women
      // 3.7 – 5.8 s the stack collapses and turns face-on: the overlapped map
      const DUR = 6000, COLLAPSE = [3700, 5800];
      intro = { t0: performance.now() };
      drop = new Map(cities.map((c) => [c.id, { lift: 0.3, fade: 0 }]));
      let womenFired = false;
      const step = () => {
        if (!intro) return;
        const t = performance.now() - intro.t0;
        for (const c of cities) {
          const e = easeInOut(clamp01((t - rank.get(c.id) * 170) / 750));
          const d = drop.get(c.id);
          d.fade = e; d.lift = (1 - e) * 0.3;
        }
        // a slow, slight turn while the sheets arrive; then a short turn back to north-up
        const turn = { tilt: 1.0, spin: -0.4 + 0.15 * clamp01(t / COLLAPSE[0]), spread: DEFAULT_SPREAD, dim: 1 };
        const c = easeInOut(clamp01((t - COLLAPSE[0]) / (COLLAPSE[1] - COLLAPSE[0])));
        Object.assign(cam, lerpCam(turn, { tilt: 0, spin: 0, spread: DEFAULT_SPREAD, dim: 0 }, c));
        if (!womenFired && t > COLLAPSE[0]) { womenFired = true; hooks.women?.(COLLAPSE[1] - COLLAPSE[0]); }
        if (t >= DUR) return skipIntro();
        draw();
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  readColors();
  layout();
  onResize(canvas, layout);
  onPrefsChange(() => { readColors(); cacheValid = false; computeTargets(); cur.set(to); draw(); });

  return {
    streets,
    set(next) {
      const viewChanged = next.view && next.view !== state.view;
      Object.assign(state, next);
      unpin(); clearHover();
      if (intro) skipIntro();
      animate(viewChanged ? ms("--t-move") * 1.6 : ms("--t-fade") * 1.2);
    },
    intro: runIntro,
    skipIntro,
    /** "2d": the flat map. "3d": lift the cities apart into sheets. */
    setMode(mode) {
      if (state.view !== "map" || intro) return;
      if (mode === "2d") { if (!flat()) toMap(); return; }
      if (cam.dim < 1) moveCam({ ...VIEW3D, dim: 1 }, ms("--t-move"));
    },
    /** City ids from the top sheet down, with each city's share of women's streets. */
    sheetOrder() {
      return [...cities].sort((a, b) => rank.get(b.id) - rank.get(a.id)).map((c) => ({ id: c.id, name: c.name, share: share.get(c.id) }));
    },
    /** 3D zoom by a factor (e.g. 1.25 in, 0.8 out); 0 resets to fit. */
    zoomBy(f) {
      if (state.view !== "map" || cam.dim < 1) return;
      moveCam({ zoom: f === 0 ? 1 : clampZoom(cam.zoom * f) }, ms("--t-fade") * 0.5);
    },
    /** Women's streets in 3D: 0 = one layer, 1 = one layer per city. */
    setSplit(v) {
      split = clamp01(v);
      cacheValid = false; draw();
    },
    /** Women's street counts per city, top sheet first (for the 3D labels). */
    womenByCity() {
      return [...cities].sort((a, b) => rank.get(b.id) - rank.get(a.id)).map((c) => ({
        id: c.id, name: c.name,
        n: streets.filter((x) => x.city === c.id && x.grp === "woman").length,
      }));
    },
    counts() {
      const shown = streets.filter((s) => visible(s) && (!state.focus || s.qid === state.focus));
      const n = { man: 0, woman: 0, other: 0 };
      for (const s of shown) n[s.grp]++;
      return { total: shown.length, cities: new Set(shown.map((s) => s.city)).size, ...n };
    },
  };
}

function lerpHex(a, b, t) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (p, s) => (p >> s) & 255;
  const c = (s) => Math.round(ch(pa, s) + (ch(pb, s) - ch(pa, s)) * t);
  return `rgb(${c(16)},${c(8)},${c(0)})`;
}
