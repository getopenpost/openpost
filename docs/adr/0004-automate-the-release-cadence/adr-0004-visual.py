"""Diagram for ADR 0004. Generate it with: python3 docs/adr/visual/diagrams.py

The helpers (tl, tr, tf for the TODAY panel; pl, pr, pf for the PROPOSED panel;
render) come from docs/adr/visual/diagrams.py. Coordinates use a 1600x1000 grid.
"""

render(
    "0004  Automate the release cadence and promotion",
    "Left: a release is whatever an agent is asked to ship. Right: schedules and labels move releases; people confirm regressions.",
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
