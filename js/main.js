// Orchestration: load local data, build the field, wire the controls.
import { loadCities, loadCityGeometry, DRAWN_CITIES } from "./data.js";
import { el, fmt, pct, tween } from "./util.js";
import { createField } from "./viz/field.js";
import { createRanking, createThumbs, createWomenIndex } from "./viz/side.js";

const $ = (id) => document.getElementById(id);

async function main() {
  const md = await loadCities();
  const T = md.totals;
  $("about-persons").textContent = fmt(T.streetsPersons);
  $("about-men").textContent = fmt(T.men);
  $("about-women").textContent = fmt(T.women);
  $("about-other").textContent = fmt(T.other);

  const geoms = await Promise.all(DRAWN_CITIES.map(loadCityGeometry));
  // display names from the 30-city list (e.g. Wrocław), so both sides agree
  for (const g of geoms) g.name = md.cities.find((c) => c.esn === g.id)?.name ?? g.name;
  const mappedNames = geoms.map((g) => g.name);

  const pctWomen = Object.fromEntries(geoms.map((g) => [g.id, md.cities.find((c) => c.esn === g.id)?.pctWomen]));
  // ---- view system ----
  //   View: Map | Stacked     the two main ways to read the data
  //   Map:  2D  explore         every street on one flat map, names on hover
  //         3D  compare         men's and women's streets pulled apart into two layers
  //                             (distance slider appears in 3D; dragging the map moves
  //                             between the two, and looking straight down folds back to 2D)
  const depth = $("depth"), sheets = $("sheets");
  let tilted = false;
  const field = createField({
    canvas: $("field"), tooltipEl: $("tooltip"), cities: geoms, pctWomen,
    // dragging or snapping moves the camera: keep the controls in step
    onCamera({ flat, spread, max }) {
      tilted = !flat;
      document.querySelector(`input[name="dim"][value="${flat ? "2d" : "3d"}"]`).checked = true;
      update();
    },
  });
  // 3D slider: women's streets together in one layer ⟷ fanned out into ten city layers
  $("zoom").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-zoom]");
    if (b) field.zoomBy(Number(b.dataset.zoom));
  });
  depth.addEventListener("input", () => {
    const v = depth.value / 100;
    field.setSplit(v);
    depth.setAttribute("aria-valuetext", v < 0.05 ? "one layer" : v > 0.95 ? "a layer per city" : "splitting into city layers");
  });

  // 3D city list (the thumbnails' job in 3D): pick one city to see only its layers
  const layerCities = $("layer-cities"), layerButtons = new Map();
  const addLayerButton = (name, label, n) => {
    const b = el("button", {
      type: "button", "aria-pressed": String(name === null),
      onclick: () => {
        select(name && b.getAttribute("aria-pressed") === "true" ? null : name);
        $("layer-pick").open = false;
      },
    }, el("span", { text: label }), el("b", { text: fmt(n) }));
    layerButtons.set(name, b);
    layerCities.append(el("li", {}, b));
  };
  const byCity = field.womenByCity();
  addLayerButton(null, "All cities", byCity.reduce((t, c) => t + c.n, 0));
  for (const c of byCity) addLayerButton(c.name, c.name, c.n);
  $("map-controls").addEventListener("change", (e) => {
    if (e.target.name !== "dim") return;
    // start fading the 3D labels and slider in (or out) as the camera starts to move
    tilted = e.target.value === "3d";
    update();
    field.setMode(e.target.value);
  });
  $("view-toggle").addEventListener("change", (e) => {
    state.view = e.target.value;
    field.set({ view: state.view });
    update();
  });


  const state = { view: "map", hl: "all", city: null, focus: null };

  const ranking = createRanking($("ranking"), md.cities, DRAWN_CITIES, (name) => select(name));
  const thumbs = createThumbs($("thumbs"), geoms, md.cities, (name) => select(name));
  const women = createWomenIndex($("women"), $("women-note"), field.streets, (qid) => focus(qid));

  function select(name) {
    state.city = name;
    state.focus = null;
    const g = geoms.find((x) => x.name === name);
    field.set({ city: g ? g.id : null, noMap: Boolean(name && !g), focus: null });
    ranking.select(name);
    thumbs.select(name, mappedNames);
    women.select(null);
    for (const [n, b] of layerButtons) b.setAttribute("aria-pressed", String(n === (name ?? null)));
    $("layer-pick-label").textContent = name && layerButtons.has(name) ? name : "All cities";
    update();
  }

  function focus(qid) {
    state.focus = qid;
    state.city = null;
    if (qid && state.hl === "man") setRadio("hl", "all");
    field.set({ focus: qid, city: null, noMap: false, hl: state.hl });
    women.select(qid);
    ranking.select(null);
    thumbs.select(null, mappedNames);
    update();
  }

  function setRadio(name, value) {
    state[name] = value;
    document.querySelector(`input[name="${name}"][value="${value}"]`).checked = true;
  }

  $("hl-toggle").addEventListener("change", (e) => {
    state.hl = e.target.value;
    field.set({ hl: state.hl });
    update();
  });

  // ---- the hidden layer: index drawer ----
  const drawer = $("drawer"), btn = $("index-btn");
  function openDrawer(open) {
    document.body.classList.toggle("drawer-open", open);
    drawer.inert = !open;
    btn.setAttribute("aria-expanded", String(open));
    if (open) (drawer.querySelector('[role="tab"][aria-selected="true"]')).focus({ preventScroll: true });
    else if (drawer.contains(document.activeElement)) btn.focus();
  }
  btn.addEventListener("click", () => openDrawer(btn.getAttribute("aria-expanded") !== "true"));
  $("drawer-close").addEventListener("click", () => openDrawer(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !drawer.inert) openDrawer(false); });

  const tabs = [...drawer.querySelectorAll('[role="tab"]')];
  function showTab(tab) {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute("aria-controls")).hidden = !on;
    }
    tab.focus();
  }
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => showTab(t));
    t.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") showTab(tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]);
    });
  });

  // chip under the map while one woman is in focus
  const chip = $("focus-chip");
  chip.addEventListener("click", () => focus(null));

  function update() {
    // Key figure: Mapping Diversity share for the selection (all 30 cities, or one city)
    const c = state.city ? md.cities.find((x) => x.name === state.city) : null;
    const f = c ? { w: c.pctWomen, m: c.pctMen, o: c.pctOther } : { w: T.pctWomen, m: T.pctMen, o: T.pctOther };
    $("fig-num").textContent = pct(f.w);
    $("fig-label").textContent = c
      ? `of streets named after people in ${c.name} honour a woman.`
      : `of streets named after people honour a woman, across ${md.cities.length} European cities.`;
    drawBar(f);

    // Caption over the field: what the lines show right now
    const n = field.counts();
    const p = state.focus ? women.people.get(state.focus) : null;
    let text;
    if (p) text = `${p.name} · ${n.total} street${n.total > 1 ? "s" : ""} in ${n.cities} cit${n.cities > 1 ? "ies" : "y"}`;
    else if (c && !mappedNames.includes(c.name)) text = `No street map for ${c.name}`;
    else text = `${c ? c.name : `${geoms.length} cities`} · ${fmt(n.total)} streets · ${fmt(n.woman)} named after women`;
    if (state.view === "map" && !p) text += tilted ? " · drag to turn · scroll to zoom" : " · pull down to tilt";
    // the 2D ⟷ 3D slider belongs to the map; city views only make sense on the flat map
    const onMap = state.view === "map";
    $("map-controls").disabled = !onMap;
    $("map-controls").classList.toggle("is-off", !onMap);
    $("stack-desc").classList.toggle("is-shown", !onMap);
    // 3D-only pieces fade in and out (no instant jumps)
    const in3d = onMap && tilted;
    $("legend").classList.toggle("is-away", in3d);
    document.querySelector(".stage__frame").classList.toggle("is-3d", in3d);
    $("zoom").classList.toggle("is-shown", in3d);
    $("depth-box").classList.toggle("is-shown", in3d);
    sheets.classList.toggle("is-shown", in3d);
    if (!in3d) $("layer-pick").open = false;
    // splitting into city layers only makes sense with every city shown
    const oneCity = Boolean(state.city);
    depth.disabled = !onMap || oneCity;
    $("depth-box").classList.toggle("is-locked", oneCity);
    // 3D layer labels: counts of the streets shown (selected city, or all ten)
    const both = n.total || 1; // share of all person-named streets shown, like the rest of the site
    $("layer-w").textContent = fmt(n.woman); $("layer-wp").textContent = pct((n.woman / both) * 100);
    $("layer-m").textContent = fmt(n.man); $("layer-mp").textContent = pct((n.man / both) * 100);
    $("layer-a").textContent = fmt(n.total);
    // city views: in 2D and Stacked. In 3D the list beside the layers does the picking.
    // (faded, not removed, so the stage keeps its size and 2D ⟷ 3D stays smooth)
    document.querySelector(".cities").classList.toggle("is-away", onMap && tilted);
    $("stage-caption").textContent = text;
    chip.hidden = !p;
    chip.textContent = p ? `Showing ${p.name} — show everyone` : "";
  }
  function drawBar(f) {
    $("fig-bar").replaceChildren(
      el("span", { style: { flexGrow: f.m, background: "var(--man)" } }),
      el("span", { style: { flexGrow: f.o, background: "var(--unknown)" } }),
      el("span", { style: { flexGrow: f.w, background: "var(--woman)" } }));
  }

  update();
  // Opening: the figure waits at 0 and counts up as the women's streets light up.
  document.body.classList.add("is-intro");
  $("fig-num").textContent = pct(0);
  drawBar({ m: 1, o: 0, w: 0 });
  const end = () => document.body.classList.remove("is-intro");
  const skip = () => field.skipIntro();
  window.addEventListener("keydown", skip, { once: true });
  await field.intro({
    women(dur) {
      tween(dur, (t) => {
        $("fig-num").textContent = pct(T.pctWomen * t);
        drawBar({ m: T.pctMen, o: T.pctOther * t, w: T.pctWomen * t });
      });
    },
    done() { end(); update(); },
  });
  window.removeEventListener("keydown", skip);
}

main().catch((err) => {
  console.error(err);
  document.body.classList.remove("is-intro");
  document.querySelector(".stage__caption").textContent = "The data could not be loaded. Serve this folder with a local web server.";
});
