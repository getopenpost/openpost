"""Diagram for ADR 0003. Generate it with: python3 docs/adr/visual/diagrams.py

The helpers (tl, tr, tf for the TODAY panel; pl, pr, pf for the PROPOSED panel;
render) come from docs/adr/visual/diagrams.py. Coordinates use a 1600x1000 grid.
"""

render(
    "0003  Gate stable releases on an upgrade test",
    "Left: what is tested today. Right: the upgrade users actually take, tested before latest moves.",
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
