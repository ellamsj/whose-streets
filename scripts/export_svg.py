"""Export the street drawings as SVG files.

Usage: python3 -I scripts/export_svg.py [data/streets] [svg]

Writes
  svg/all-cities-overlapped.svg   the ten cities laid on top of each other
  svg/<city>.svg                  one file per city

It follows the site's rules: only streets whose namesake is identified, each
whole city scaled as large as it fits the square, men drawn first and women on
top, and the light-mode colours from css/tokens.css. Every city and every gender
is its own <g> group (named with id/inkscape:label), so the files open as
layers in Illustrator, Figma or Inkscape. The paper background is its own layer
too, so it can be hidden for a transparent export.
"""
import json, os, sys

CITIES = ["paris", "berlin", "brussels", "warsaw", "vienna", "lisbon", "copenhagen", "madrid", "budapest", "wroclaw"]
SIZE = 1200          # px, square artboard
PAD = 0.97           # share of the artboard a city may fill
PAPER = "#f3f0e6"
# group -> (colour, opacity, stroke width); from tokens.css (light mode)
STYLE = {
    "man":   ("#3d6db8", 0.38, 0.9),
    "other": ("#8a8590", 0.35, 0.9),
    "woman": ("#c92a6d", 0.68, 1.15),
}
# a single city has far fewer overlapping lines, so it is drawn bolder
STYLE_CITY = {
    "man":   ("#3d6db8", 0.75, 1.3),
    "other": ("#8a8590", 0.6, 1.3),
    "woman": ("#c92a6d", 0.95, 1.7),
}
ORDER = ["man", "other", "woman"]   # women last, so they sit on top
LABEL = {"man": "named after men", "other": "named after several people", "woman": "named after women"}


def group(g):
    return g if g in ("man", "woman") else "other"


def load(src, cid):
    city = json.load(open(os.path.join(src, cid + ".json"), encoding="utf8"))
    streets = [s for s in city["streets"] if s.get("p")]
    xs = [v for s in streets for l in s["l"] for v in l[0::2]]
    ys = [v for s in streets for l in s["l"] for v in l[1::2]]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    k = SIZE * PAD / max(x1 - x0, y1 - y0)
    ox = SIZE / 2 - (x0 + x1) / 2 * k
    oy = SIZE / 2 - (y0 + y1) / 2 * k
    paths = {g: [] for g in ORDER}
    for s in streets:
        for l in s["l"]:
            pts = [(round(l[i] * k + ox, 1), round(l[i + 1] * k + oy, 1)) for i in range(0, len(l), 2)]
            if len(pts) < 2:
                continue
            d = "M" + "L".join(f"{x:g} {y:g}" for x, y in pts)
            paths[group(s["g"])].append(d)
    return city["name"], paths, len(streets)


def esc(t):
    return t.replace("&", "&amp;").replace("<", "&lt;").replace('"', "&quot;")


def city_group(cid, name, paths, indent="  "):
    out = [f'{indent}<g id="{cid}" inkscape:groupmode="layer" inkscape:label="{esc(name)}">']
    for g in ORDER:
        if not paths[g]:
            continue
        col, op, w = STYLE_CITY[g]
        out.append(f'{indent}  <g id="{cid}-{g}" inkscape:label="{esc(name)} · {LABEL[g]}" stroke="{col}" stroke-opacity="{op}" stroke-width="{w}">')
        out.append(f'{indent}    <path d="{" ".join(paths[g])}"/>')
        out.append(f"{indent}  </g>")
    out.append(f"{indent}</g>")
    return "\n".join(out)


def svg(title, body, background=True):
    bg = f"""  <g id="background" inkscape:groupmode="layer" inkscape:label="background">
    <rect width="{SIZE}" height="{SIZE}" fill="{PAPER}"/>
  </g>
""" if background else ""
    blend = ' style="mix-blend-mode:multiply"' if background else ""
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
     width="{SIZE}" height="{SIZE}" viewBox="0 0 {SIZE} {SIZE}">
  <title>{esc(title)}</title>
  <desc>Streets named after people. Street data © OpenStreetMap contributors (ODbL), via EqualStreetNames; namesakes from Wikidata.</desc>
{bg}  <g id="streets" fill="none" stroke-linecap="round" stroke-linejoin="round"{blend}>
{body}
  </g>
</svg>
"""


if __name__ == "__main__":
    src = sys.argv[1] if len(sys.argv) > 1 else "data/streets"
    out = sys.argv[2] if len(sys.argv) > 2 else "svg"
    os.makedirs(out, exist_ok=True)
    loaded = [(cid, *load(src, cid)) for cid in CITIES]

    # overlap: all men first (every city), then other, then all women, like the site
    layers = []
    for g in ORDER:
        col, op, w = STYLE[g]
        parts = [f'    <g id="all-{g}" inkscape:groupmode="layer" inkscape:label="{LABEL[g]}" stroke="{col}" stroke-opacity="{op}" stroke-width="{w}">']
        for cid, name, paths, _ in loaded:
            if paths[g]:
                parts.append(f'      <path id="{cid}-{g}" inkscape:label="{esc(name)}" d="{" ".join(paths[g])}"/>')
        parts.append("    </g>")
        layers.append("\n".join(parts))
    total = sum(n for *_, n in loaded)
    p = os.path.join(out, "all-cities-overlapped.svg")
    open(p, "w", encoding="utf8").write(svg(f"Ten European cities, overlapped: {total:,} streets named after people", "\n".join(layers)))
    print(p, round(os.path.getsize(p) / 1e6, 1), "MB")

    # variants of the overlap, all on the same 1200 px square so they stack as layers
    def overlap(groups, colour, opacity, width, gid, label):
        parts = [f'    <g id="{gid}" inkscape:groupmode="layer" inkscape:label="{label}" stroke="{colour}" stroke-opacity="{opacity}" stroke-width="{width}">']
        for cid, name, paths, _ in loaded:
            d = " ".join(d for g in groups for d in paths[g])
            if d:
                parts.append(f'      <path id="{gid}-{cid}" inkscape:label="{esc(name)}" d="{d}"/>')
        parts.append("    </g>")
        return "\n".join(parts)

    variants = [
        # 1. every street in one grey, on the paper background
        ("all-cities-grey.svg", f"Ten European cities, overlapped: {total:,} streets named after people",
         overlap(ORDER, "#3b3842", 0.3, 0.9, "all", "all streets"), True),
        # 2. only streets named after men, transparent background
        ("all-cities-men-transparent.svg", "Ten European cities, overlapped: streets named after men",
         overlap(["man"], *STYLE["man"], "men", "named after men"), False),
        # 3. only streets named after women, transparent background
        ("all-cities-women-transparent.svg", "Ten European cities, overlapped: streets named after women",
         overlap(["woman"], *STYLE["woman"], "women", "named after women"), False),
    ]
    for fn, title, body, bg in variants:
        p = os.path.join(out, fn)
        open(p, "w", encoding="utf8").write(svg(title, body, background=bg))
        print(p, round(os.path.getsize(p) / 1e6, 1), "MB")

    for cid, name, paths, n in loaded:
        p = os.path.join(out, cid + ".svg")
        open(p, "w", encoding="utf8").write(svg(f"{name}: {n:,} streets named after people", city_group(cid, name, paths, "    ")))
        print(p, round(os.path.getsize(p) / 1e6, 1), "MB")
