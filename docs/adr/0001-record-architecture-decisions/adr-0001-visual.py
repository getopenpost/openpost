"""Diagram for ADR 0001. Generate it with: python3 docs/adr/visual/diagrams.py

The helpers (tl, tr, tf for the TODAY panel; pl, pr, pf for the PROPOSED panel;
render) come from docs/adr/visual/diagrams.py. Coordinates use a 1600x1000 grid.
"""

render(
    "0001  Record architecture decisions in public",
    "Left: where decisions live today. Right: an ADR with explanation and diagram before implementation.",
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
