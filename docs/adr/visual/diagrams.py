"""Generates each ADR's diagram as docs/adr/NNNN-slug/adr-NNNN-visual.svg.

Each diagram is a list of boxes and arrows on a fixed canvas. Edit the specs below and re-run:
    python3 docs/adr/visual/diagrams.py
"""
from html import escape
from pathlib import Path

OUT = Path(__file__).parent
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


def render(name, title, subtitle, panels, boxes, edges):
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
    (OUT.parent / name / f"adr-{name[:4]}-visual.svg").write_text("\n".join(s) + "\n", encoding="utf-8")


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


# ---------- 0001 ----------
render("0001-record-architecture-decisions",
       "0001  Record architecture decisions in public",
       "Left: where decisions live today. Right: an ADR with explanation and diagram before implementation.",
       PANELS,
       [
           tl("m1", 180, 70, ["Maintainer + agents"], "actor"),
           tl("v1", 310, 100, ["Vikunja", "private specs", "and priorities"], "store"),
           tr("h1", 160, 110, ["Hindsight bank", "private durable", "decisions"], "store"),
           tl("c1", 480, 80, ["Commit to main", "and release"]),
           tl("n1", 640, 90, ["Release notes", "after latest moved"]),
           tr("u1", 640, 90, ["Contributors and", "self-hosters"], "actor"),
           tf("x1", 820, 100, ["Nobody outside can see or question a decision",
                                "before it reaches every install"], "bad"),
           pl("i2", 180, 70, ["Issue or idea"], "actor"),
           pr("a2", 170, 90, ["Proposed ADR", "record + explained", "+ diagram"]),
           pr("p2", 330, 80, ["pushback", "challenges it"], "warn"),
           pl("d2", 330, 80, ["Maintainer", "accepts or rejects"], "actor"),
           pl("r2", 490, 80, ["Implementation PRs", "reference the ADR"]),
           pr("k2", 490, 80, ["Agents check", "docs/adr/ first"], "good"),
           pl("f2", 650, 90, ["Confirmation", "links to evidence"], "good"),
           pr("u2", 650, 90, ["Contributors and", "self-hosters read", "it before release"], "good"),
           pf("y2", 820, 100, ["Decisions are public, reviewable and checked",
                                "before and after they ship"], "good"),
       ],
       [
           ("m1", "v1", "plans in"), ("m1", "h1", "remembers in"),
           ("v1", "c1", ""), ("c1", "n1", "writes"), ("n1", "u1", "too late", "bad"),
           ("i2", "a2", "write"), ("a2", "p2", "challenge"), ("p2", "d2", "verdict"),
           ("d2", "r2", "accepted", "good"), ("k2", "r2", ""), ("r2", "f2", "proves"),
       ])

# ---------- 0002 ----------
render("0002-separate-release-channels",
       "0002  Separate edge, beta and stable release channels",
       "Left: one tag reaches everyone at once. Right: each channel has its own audience; only stable moves latest.",
       PANELS,
       [
           tl("c1", 180, 80, ["main commit", "CI passed"]),
           tl("t1", 330, 80, ["release ship", "tag vX.Y.Z"]),
           tl("i1", 480, 90, ["Image gets", "vX.Y.Z + latest"], "warn"),
           tr("h1", 330, 80, ["Hosted", "deployed"], "actor"),
           tr("g1", 480, 90, ["GitHub release", "marked latest"]),
           tl("s1", 650, 90, ["Self-hosters", "on latest"], "actor"),
           tr("x1", 650, 90, ["10 releases in", "31 hours, 2 majors"], "bad"),
           tf("y1", 830, 90, ["Hosted's pace becomes every self-hoster's pace"], "bad"),
           pl("c2", 180, 80, ["main commit", "CI passed"]),
           pr("e2", 180, 80, ["edge", ":edge, :sha-<sha>"], "warn"),
           pl("r2", 330, 90, ["vX.Y.Z-rc.N", "release candidate"]),
           pr("b2", 330, 90, ["beta", ":beta, pre-release"], "warn"),
           pr("h2", 490, 80, ["Hosted", "deploys every rc"], "actor"),
           pl("g2", 490, 80, ["Promotion gate", "ADR 0003 + 0004"], "good"),
           pl("s2", 650, 100, ["stable vX.Y.Z", ":latest :X :X.Y", "same digest"], "good"),
           pr("u2", 650, 100, ["Self-hosters", "fewer, tested", "releases"], "good"),
           pf("y2", 830, 90, ["Edge builds can still go to Hosted any time", "latest moves only on a stable release"], "good"),
       ],
       [
           ("c1", "t1", "ship"), ("t1", "i1", "promote"), ("t1", "h1", "deploy"),
           ("i1", "s1", "all at once", "bad"), ("i1", "g1", ""),
           ("c2", "e2", "always"), ("c2", "r2", "cut"), ("r2", "b2", "tag"),
           ("b2", "h2", "deploy"), ("r2", "g2", "soak"), ("g2", "s2", "promote", "good"),
           ("s2", "u2", "latest", "good"),
       ])

# ---------- 0003 ----------
render("0003-gate-stable-on-an-upgrade-test",
       "0003  Gate stable releases on an upgrade test",
       "Left: what is tested today. Right: the upgrade users actually take, tested before latest moves.",
       PANELS,
       [
           tl("u1", 180, 100, ["Migration unit tests", "fixtures inside", "the test process"], "good"),
           tr("s1", 180, 100, ["Image smoke test", "candidate on an", "empty /data"], "good"),
           tf("g1", 360, 110, ["Not tested: the candidate image starting on a /data",
                                "volume the previous release created and filled",
                                "(entrypoint, bundled PostgreSQL, real data, secrets)"], "bad"),
           tl("p1", 560, 90, ["Self-hoster", "v7 /data"], "actor"),
           tr("n1", 560, 90, ["New image", "on latest"]),
           tf("x1", 740, 110, ["The first real upgrade test happens on a user's install"], "bad"),
           pl("o2", 180, 80, ["Previous stable", "image from GHCR"]),
           pr("d2", 180, 80, ["Seed via API", "posts, media, tokens"]),
           pl("c2", 340, 80, ["Stop, then start", "candidate image"]),
           pr("v2", 340, 80, ["Same /data", "same environment"], "store"),
           pl("a2", 500, 100, ["Assert", "data, auth, schedule,", "clean restart"], "good"),
           pr("w2", 500, 100, ["Variants", "external PostgreSQL,", "oldest source"]),
           pf("z2", 680, 90, ["Green for the candidate's exact digest", "before it may become stable"], "good"),
           pf("q2", 820, 90, ["Runs on every rc tag and nightly on main"], "neutral"),
       ],
       [
           ("u1", "g1", "", "bad"), ("s1", "g1", "", "bad"),
           ("p1", "n1", "upgrade"), ("n1", "x1", "", "bad"),
           ("o2", "d2", "fill"), ("d2", "c2", ""), ("v2", "c2", "mount"),
           ("c2", "a2", "check"), ("w2", "a2", "repeat"), ("a2", "z2", "", "good"),
       ])

# ---------- 0004 ----------
render("0004-automate-the-release-cadence",
       "0004  Automate the release cadence and promotion",
       "Left: a release is whatever an agent is asked to ship. Right: schedules and labels move releases; people confirm regressions.",
       PANELS,
       [
           tl("r1", 180, 80, ["Request to release"], "actor"),
           tl("a1", 330, 80, ["Agent runs", "release ship"]),
           tl("t1", 480, 80, ["Tag and publish", "to everyone"], "warn"),
           tr("x1", 330, 100, ["No soak time", "no regression check", "no upgrade gate"], "bad"),
           tr("y1", 500, 100, ["Cadence depends on", "how often someone", "asks"], "bad"),
           pl("k2", 180, 80, ["Every 2nd Monday", "cut release/X.Y"], "actor"),
           pr("c2", 180, 80, ["rc.1, rc.N", "to beta and Hosted"], "warn"),
           pl("f2", 330, 90, ["Fix on main", "label backport"]),
           pr("b2", 330, 90, ["Bot cherry-picks", "into release/X.Y"]),
           pl("i2", 490, 110, ["Bug report form", "version field", "confirmed regression"]),
           pr("g2", 490, 110, ["Daily gate", "7 days on beta,", "no open regression,", "upgrade test green"], "good"),
           pl("p2", 670, 90, ["Patch vX.Y.Z", "security, data loss"], "good"),
           pr("s2", 670, 90, ["Promote vX.Y.0", "to stable"], "good"),
           pf("z2", 820, 100, ["Maintainer: label backports, confirm regressions,", "override promotion with a recorded reason"], "neutral"),
       ],
       [
           ("r1", "a1", "asks"), ("a1", "t1", "tags"), ("a1", "x1", "", "bad"), ("t1", "y1", "", "bad"),
           ("k2", "c2", "tag"), ("f2", "b2", "label"), ("b2", "c2", "rc.N"),
           ("i2", "g2", "blocks", "bad"), ("g2", "s2", "passes", "good"), ("s2", "p2", "then", "good"),
       ])

# ---------- 0005 ----------
render("0005-introduce-breaking-changes-at-the-start-of-a-cycle",
       "0005  Breaking changes start a release cycle",
       "Left: a breaking change can land and ship any day. Right: it is decided, announced and soaked before stable.",
       PANELS,
       [
           tl("b1", 180, 80, ["Breaking commit", "or migration"], "actor"),
           tl("m1", 330, 80, ["Merged to main", "any day"]),
           tl("v1", 480, 80, ["Major version", "computed"]),
           tl("l1", 630, 80, ["On latest", "hours later"], "warn"),
           tr("x1", 330, 100, ["v8 spec committed", "13 hours before", "v8 was latest"], "bad"),
           tr("n1", 630, 80, ["Self-hosters read", "release notes after"], "bad"),
           tf("y1", 800, 100, ["Starting the previous release again does not undo it"], "bad"),
           pl("a2", 180, 80, ["Accepted ADR", "upgrade path, guards"], "good"),
           pr("d2", 180, 80, ["Stable release with", "deprecation warning"], "warn"),
           pl("c2", 330, 90, ["Merge before the", "scheduled cut"]),
           pr("n2", 330, 90, ["changes/ upgrade", "notes, CI-enforced"], "good"),
           pl("r2", 480, 90, ["rc.1 to beta", "full soak"], "warn"),
           pr("u2", 480, 90, ["Upgrade test with", "expected-failure guards"], "good"),
           pl("s2", 640, 90, ["Stable major", "one per cycle"], "good"),
           pr("k2", 640, 90, ["Backports refuse", "migrations and breaks"], "good"),
           pf("y2", 800, 100, ["Self-hosters see it coming: ADR, warning, beta, then stable"], "good"),
       ],
       [
           ("b1", "m1", ""), ("m1", "v1", ""), ("v1", "l1", "release"), ("m1", "x1", "", "bad"), ("l1", "n1", "", "bad"),
           ("a2", "d2", "announce"), ("a2", "c2", "then"), ("c2", "n2", "with"), ("c2", "r2", "cut"),
           ("r2", "u2", "gate"), ("r2", "s2", "promote", "good"),
       ])
