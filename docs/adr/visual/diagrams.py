"""Shared drawing helpers for the ADR diagrams, and the generator that runs them.

Each ADR keeps its own diagram source next to its record, in
docs/adr/NNNN-slug/adr-NNNN-visual.py. That file calls render() once with the
boxes and arrows for its TODAY and PROPOSED panels. Running this script
executes every diagram source and writes adr-NNNN-visual.svg next to it:

    python3 docs/adr/visual/diagrams.py

Change this file only to change the shared style or layout.
"""
import runpy
import sys
from html import escape
from pathlib import Path

ADR_ROOT = Path(__file__).resolve().parent.parent
_rendered = []
# Layout coordinates below are written for a 1600x1000 grid and scaled by S;
# text keeps its size, so a larger S gives the boxes and arrow labels more room.
S = 1.25
W, H = round(1600 * S), round(1000 * S)

STYLES = {
    "neutral": ("#ffffff", "#334155", "#0f172a"),
    "actor": ("#e0e7ff", "#3730a3", "#1e1b4b"),
    "store": ("#f1f5f9", "#475569", "#0f172a"),
    "bad": ("#fee2e2", "#b91c1c", "#7f1d1d"),
    "good": ("#dcfce7", "#15803d", "#14532d"),
    "warn": ("#fef3c7", "#b45309", "#78350f"),
}
EDGE = {"neutral": "#334155", "bad": "#b91c1c", "good": "#15803d"}


def box(id, x, y, w, h, lines, style="neutral"):
    return {"id": id, "x": x * S, "y": y * S, "w": w * S, "h": h * S, "lines": lines, "style": style}


def anchor(b, tx, ty):
    """Point on the border of box b facing (tx, ty)."""
    cx, cy = b["x"] + b["w"] / 2, b["y"] + b["h"] / 2
    dx, dy = tx - cx, ty - cy
    if abs(dx) * b["h"] > abs(dy) * b["w"]:
        return (b["x"] + b["w"] if dx > 0 else b["x"], cy)
    return (cx, b["y"] + b["h"] if dy > 0 else b["y"])


def render(title, subtitle, boxes, edges, panels=None):
    panels = PANELS if panels is None else panels
    idx = {b["id"]: b for b in boxes}
    s = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" '
         'font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">',
         '<defs>']
    for k, c in EDGE.items():
        s.append(f'<marker id="a-{k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" '
                 f'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="{c}"/></marker>')
    s.append('</defs>')
    s.append(f'<rect width="{W}" height="{H}" fill="#ffffff"/>')
    s.append(f'<text x="40" y="58" font-size="34" font-weight="700" fill="#0f172a">{escape(title)}</text>')
    s.append(f'<text x="40" y="92" font-size="20" fill="#475569">{escape(subtitle)}</text>')
    for (px, py, pw, ph, label, style) in panels:
        fill = {"bad": "#fff7f7", "good": "#f6fdf8", "neutral": "#f8fafc"}[style]
        stroke = EDGE[style]
        s.append(f'<rect x="{px}" y="{py}" width="{pw}" height="{ph}" rx="16" fill="{fill}" '
                 f'stroke="{stroke}" stroke-width="2" stroke-dasharray="8 6"/>')
        s.append(f'<text x="{px + 20}" y="{py + 36}" font-size="24" font-weight="700" fill="{stroke}">'
                 f'{escape(label)}</text>')
    labels = []
    for e in edges:
        a, b = idx[e[0]], idx[e[1]]
        label = e[2] if len(e) > 2 else ""
        style = e[3] if len(e) > 3 else "neutral"
        bx, by = b["x"] + b["w"] / 2, b["y"] + b["h"] / 2
        ax, ay = a["x"] + a["w"] / 2, a["y"] + a["h"] / 2
        x1, y1 = anchor(a, bx, by)
        x2, y2 = anchor(b, ax, ay)
        c = EDGE[style]
        s.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{c}" stroke-width="3" '
                 f'marker-end="url(#a-{style})"/>')
        if label:
            labels.append(((x1 + x2) / 2, (y1 + y2) / 2, label, c))
    for b in boxes:
        fill, stroke, text = STYLES[b["style"]]
        s.append(f'<rect x="{b["x"]}" y="{b["y"]}" width="{b["w"]}" height="{b["h"]}" rx="10" '
                 f'fill="{fill}" stroke="{stroke}" stroke-width="2.5"/>')
        n = len(b["lines"])
        lh = 24
        y0 = b["y"] + b["h"] / 2 - (n - 1) * lh / 2 + 7
        for i, line in enumerate(b["lines"]):
            bold = i == 0
            s.append(f'<text x="{b["x"] + b["w"] / 2}" y="{y0 + i * lh}" font-size="{19 if bold else 17}" '
                     f'text-anchor="middle" fill="{text}" font-weight="{700 if bold else 400}">'
                     f'{escape(line)}</text>')
    for (mx, my, label, c) in labels:
        tw = 9.6 * len(label) + 16
        s.append(f'<rect x="{mx - tw / 2}" y="{my - 15}" width="{tw}" height="28" rx="6" fill="#ffffff" '
                 f'stroke="{c}" stroke-width="1.5"/>')
        s.append(f'<text x="{mx}" y="{my + 5}" font-size="17" text-anchor="middle" fill="{c}" '
                 f'font-weight="600">{escape(label)}</text>')
    s.append('</svg>')
    _rendered.append("\n".join(s) + "\n")


L = tuple(v * S for v in (30, 120, 760, 850))   # left panel: today
R = tuple(v * S for v in (810, 120, 760, 850))  # right panel: proposed
PANELS = [(*L, "TODAY", "bad"), (*R, "PROPOSED", "good")]

# Column grid: side-by-side boxes keep a 160px gap so arrow labels fit between them.
TL, TR, TW, TFULL = 90, 500, 250, 660         # today: left col, right col, col width, full width
PL, PR, PLW, PRW, PFULL = 860, 1250, 230, 270, 660


def tl(id, y, h, lines, style="neutral"): return box(id, TL, y, TW, h, lines, style)
def tr(id, y, h, lines, style="neutral"): return box(id, TR, y, TW, h, lines, style)
def tf(id, y, h, lines, style="neutral"): return box(id, TL, y, TFULL, h, lines, style)
def pl(id, y, h, lines, style="neutral"): return box(id, PL, y, PLW, h, lines, style)
def pr(id, y, h, lines, style="neutral"): return box(id, PR, y, PRW, h, lines, style)
def pf(id, y, h, lines, style="neutral"): return box(id, PL, y, PFULL, h, lines, style)


HELPERS = {name: globals()[name] for name in
           ("box", "render", "tl", "tr", "tf", "pl", "pr", "pf", "PANELS", "TL", "TR", "TW", "TFULL",
            "PL", "PR", "PLW", "PRW", "PFULL")}


def main():
    sources = sorted(ADR_ROOT.glob("[0-9][0-9][0-9][0-9]-*/adr-[0-9][0-9][0-9][0-9]-visual.py"))
    if not sources:
        sys.exit("no adr-NNNN-visual.py sources found")
    for source in sources:
        _rendered.clear()
        runpy.run_path(str(source), init_globals=HELPERS)
        if len(_rendered) != 1:
            sys.exit(f"{source.relative_to(ADR_ROOT)} must call render() exactly once")
        target = source.with_suffix(".svg")
        target.write_text(_rendered[0], encoding="utf-8")
        print(f"wrote {target.relative_to(ADR_ROOT)}")


if __name__ == "__main__":
    main()
