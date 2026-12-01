"""Diagram for ADR 0005. Generate it with: python3 docs/adr/visual/diagrams.py

The helpers (tl, tr, tf for the TODAY panel; pl, pr, pf for the PROPOSED panel;
render) come from docs/adr/visual/diagrams.py. Coordinates use a 1600x1000 grid.
"""

render(
    "0005  Breaking changes start a release cycle",
    "Left: a breaking change can land and ship any day. Right: it is decided, announced and soaked before stable.",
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
