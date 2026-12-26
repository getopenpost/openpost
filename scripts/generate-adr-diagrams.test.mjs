import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  anchor,
  generateDiagrams,
  renderDiagram,
  validateDiagram,
} from "./generate-adr-diagrams.mjs";

const diagram = {
  title: "0001  Example",
  subtitle: "Left: today. Right: proposed.",
  boxes: [
    { id: "a", at: "today-left", y: 180, h: 80, lines: ["Today", "step"], style: "actor" },
    { id: "b", at: "proposed-left", y: 180, h: 80, lines: ["Proposed <&>"], style: "good" },
  ],
  edges: [{ from: "a", to: "b", label: "becomes", style: "good" }],
};

function adrRoot(source) {
  const root = mkdtempSync(path.join(tmpdir(), "adr-diagrams-"));
  mkdirSync(path.join(root, "0001-example"));
  writeFileSync(
    path.join(root, "0001-example/adr-0001-visual.mjs"),
    `export default ${JSON.stringify(source)};\n`,
  );
  return root;
}

test("renders labelled boxes, edges and escaped text", () => {
  const svg = renderDiagram(diagram);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="2000" height="1250"/u);
  assert.match(svg, />Proposed &lt;&amp;&gt;</u);
  assert.match(svg, /marker-end="url\(#a-good\)"/u);
  assert.match(svg, />becomes</u);
});

test("an edge leaves the box border that faces its target", () => {
  const box = { x: 0, y: 0, w: 100, h: 50 };
  assert.deepEqual(anchor(box, 500, 25), [100, 25]);
  assert.deepEqual(anchor(box, 50, -500), [50, 0]);
});

test("validation names unknown placements, styles and edge ends", () => {
  const broken = {
    ...diagram,
    boxes: [{ id: "a", at: "middle", y: 1, h: 1, lines: ["x"], style: "loud" }],
    edges: [{ from: "a", to: "missing" }],
  };
  assert.deepEqual(validateDiagram(broken, "adr-0001-visual.mjs"), [
    "adr-0001-visual.mjs: box a has unknown placement middle",
    "adr-0001-visual.mjs: box a has unknown style loud",
    "adr-0001-visual.mjs: edge a -> missing names unknown box missing",
  ]);
});

test("check mode reports a diagram whose SVG no longer matches its source", async () => {
  const root = adrRoot(diagram);
  try {
    assert.deepEqual((await generateDiagrams({ root, check: true })).stale, [
      "0001-example/adr-0001-visual.svg",
    ]);
    const { written } = await generateDiagrams({ root });
    assert.deepEqual(written, ["0001-example/adr-0001-visual.svg"]);
    assert.equal(
      readFileSync(path.join(root, "0001-example/adr-0001-visual.svg"), "utf8"),
      renderDiagram(diagram),
    );
    assert.deepEqual((await generateDiagrams({ root, check: true })).stale, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the committed ADR diagrams match their sources", async () => {
  const { problems, stale } = await generateDiagrams({ check: true });
  assert.deepEqual(problems, []);
  assert.deepEqual(stale, []);
});
