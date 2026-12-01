"""Diagram for ADR 0002. Generate it with: python3 docs/adr/visual/diagrams.py

The helpers (tl, tr, tf for the TODAY panel; pl, pr, pf for the PROPOSED panel;
render) come from docs/adr/visual/diagrams.py. Coordinates use a 1600x1000 grid.
"""

render(
    "0002  Separate edge, beta and stable release channels",
    "Left: one tag reaches everyone at once. Right: each channel has its own audience; only stable moves latest.",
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
