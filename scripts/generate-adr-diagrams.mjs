#!/usr/bin/env bun

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Generates each ADR's diagram, docs/adr/NNNN-slug/adr-NNNN-visual.svg, from
// the data module next to it, adr-NNNN-visual.mjs. A data module default-exports
// { title, subtitle, boxes, edges } and imports nothing; this script owns the
// layout and the drawing. `--check` reports diagrams whose SVG no longer
// matches their data instead of writing them.

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const adrRoot = path.join(repositoryRoot, "docs/adr");

// Layout coordinates are written for a 1600x1000 grid and scaled by SCALE;
// text keeps its size, so a larger scale gives boxes and arrow labels more room.
const SCALE = 1.25;
const WIDTH = 1600 * SCALE;
const HEIGHT = 1000 * SCALE;

const BOX_STYLES = {
  neutral: ["#ffffff", "#334155", "#0f172a"],
  actor: ["#e0e7ff", "#3730a3", "#1e1b4b"],
  store: ["#f1f5f9", "#475569", "#0f172a"],
  bad: ["#fee2e2", "#b91c1c", "#7f1d1d"],
  good: ["#dcfce7", "#15803d", "#14532d"],
  warn: ["#fef3c7", "#b45309", "#78350f"],
};
const EDGE_STYLES = { neutral: "#334155", bad: "#b91c1c", good: "#15803d" };
const PANEL_FILLS = { bad: "#fff7f7", good: "#f6fdf8" };

const PANELS = [
  { x: 30, y: 120, w: 760, h: 850, label: "TODAY", style: "bad" },
  { x: 810, y: 120, w: 760, h: 850, label: "PROPOSED", style: "good" },
];

// Side-by-side boxes keep a 160px gap so arrow labels fit between them.
export const PLACEMENTS = {
  "today-left": { x: 90, w: 250 },
  "today-right": { x: 500, w: 250 },
  "today-full": { x: 90, w: 660 },
  "proposed-left": { x: 860, w: 230 },
  "proposed-right": { x: 1250, w: 270 },
  "proposed-full": { x: 860, w: 660 },
};

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

// Point on the border of a box that faces (tx, ty).
export function anchor(box, tx, ty) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (Math.abs(dx) * box.h > Math.abs(dy) * box.w) return [dx > 0 ? box.x + box.w : box.x, cy];
  return [cx, dy > 0 ? box.y + box.h : box.y];
}

function shapeProblems(diagram) {
  const problems = [];
  for (const key of ["title", "subtitle"]) {
    if (typeof diagram?.[key] !== "string" || !diagram[key]) problems.push(`${key} is required`);
  }
  if (!Array.isArray(diagram?.boxes) || diagram.boxes.length === 0) {
    problems.push("boxes must be a non-empty array");
  }
  if (!Array.isArray(diagram?.edges)) problems.push("edges must be an array");
  return problems;
}

function boxProblems(box) {
  const problems = [];
  if (!PLACEMENTS[box.at]) problems.push(`box ${box.id} has unknown placement ${box.at}`);
  if (!BOX_STYLES[box.style ?? "neutral"])
    problems.push(`box ${box.id} has unknown style ${box.style}`);
  if (!Number.isFinite(box.y) || !Number.isFinite(box.h)) {
    problems.push(`box ${box.id} needs numeric y and h`);
  }
  if (!Array.isArray(box.lines) || box.lines.length === 0) {
    problems.push(`box ${box.id} needs at least one line`);
  }
  return problems;
}

function edgeProblems(edge, ids) {
  const name = `edge ${edge.from} -> ${edge.to}`;
  const problems = [edge.from, edge.to]
    .filter((end) => !ids.has(end))
    .map((end) => `${name} names unknown box ${end}`);
  if (!EDGE_STYLES[edge.style ?? "neutral"])
    problems.push(`${name} has unknown style ${edge.style}`);
  return problems;
}

export function validateDiagram(diagram, source = "diagram") {
  let problems = shapeProblems(diagram);
  if (problems.length === 0) {
    const ids = new Set();
    for (const box of diagram.boxes) {
      if (ids.has(box.id)) problems.push(`box ${box.id} is declared twice`);
      ids.add(box.id);
      problems.push(...boxProblems(box));
    }
    for (const edge of diagram.edges) problems.push(...edgeProblems(edge, ids));
  }
  return problems.map((problem) => `${source}: ${problem}`);
}

function scaledBoxes(diagram) {
  return diagram.boxes.map((box) => {
    const { x, w } = PLACEMENTS[box.at];
    return {
      ...box,
      style: box.style ?? "neutral",
      x: x * SCALE,
      y: box.y * SCALE,
      w: w * SCALE,
      h: box.h * SCALE,
    };
  });
}

function frameSvg(diagram) {
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">`,
    "<defs>",
  ];
  for (const [style, color] of Object.entries(EDGE_STYLES)) {
    svg.push(
      `<marker id="a-${style}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${color}"/></marker>`,
    );
  }
  svg.push("</defs>");
  svg.push(`<rect width="${WIDTH}" height="${HEIGHT}" fill="#ffffff"/>`);
  svg.push(
    `<text x="40" y="58" font-size="34" font-weight="700" fill="#0f172a">${escapeXml(diagram.title)}</text>`,
  );
  svg.push(
    `<text x="40" y="92" font-size="20" fill="#475569">${escapeXml(diagram.subtitle)}</text>`,
  );
  for (const panel of PANELS) {
    const [x, y, w, h] = [panel.x, panel.y, panel.w, panel.h].map((value) => value * SCALE);
    const stroke = EDGE_STYLES[panel.style];
    svg.push(
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="${PANEL_FILLS[panel.style]}" stroke="${stroke}" stroke-width="2" stroke-dasharray="8 6"/>`,
    );
    svg.push(
      `<text x="${x + 20}" y="${y + 36}" font-size="24" font-weight="700" fill="${stroke}">${escapeXml(panel.label)}</text>`,
    );
  }
  return svg;
}

function edgeSvg(edges, byId) {
  const lines = [];
  const labels = [];
  for (const edge of edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    const style = edge.style ?? "neutral";
    const color = EDGE_STYLES[style];
    const [x1, y1] = anchor(from, to.x + to.w / 2, to.y + to.h / 2);
    const [x2, y2] = anchor(to, from.x + from.w / 2, from.y + from.h / 2);
    lines.push(
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="3" marker-end="url(#a-${style})"/>`,
    );
    if (edge.label) labels.push({ x: (x1 + x2) / 2, y: (y1 + y2) / 2, text: edge.label, color });
  }
  return { lines, labels };
}

function boxSvg(box) {
  const [fill, stroke, text] = BOX_STYLES[box.style];
  const lineHeight = 24;
  const firstLine = box.y + box.h / 2 - ((box.lines.length - 1) * lineHeight) / 2 + 7;
  return [
    `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="2.5"/>`,
    ...box.lines.map((line, index) => {
      const bold = index === 0;
      return `<text x="${box.x + box.w / 2}" y="${firstLine + index * lineHeight}" font-size="${bold ? 19 : 17}" text-anchor="middle" fill="${text}" font-weight="${bold ? 700 : 400}">${escapeXml(line)}</text>`;
    }),
  ];
}

function labelSvg(label) {
  const width = 9.6 * label.text.length + 16;
  return [
    `<rect x="${label.x - width / 2}" y="${label.y - 15}" width="${width}" height="28" rx="6" fill="#ffffff" stroke="${label.color}" stroke-width="1.5"/>`,
    `<text x="${label.x}" y="${label.y + 5}" font-size="17" text-anchor="middle" fill="${label.color}" font-weight="600">${escapeXml(label.text)}</text>`,
  ];
}

// Edges are drawn under the boxes, and their labels on top of everything.
export function renderDiagram(diagram) {
  const boxes = scaledBoxes(diagram);
  const { lines, labels } = edgeSvg(diagram.edges, new Map(boxes.map((box) => [box.id, box])));
  const svg = [
    ...frameSvg(diagram),
    ...lines,
    ...boxes.flatMap(boxSvg),
    ...labels.flatMap(labelSvg),
    "</svg>",
  ];
  return `${svg.join("\n")}\n`;
}

export function diagramSources(root = adrRoot) {
  const sources = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const match = entry.isDirectory() && /^(\d{4})-/.exec(entry.name);
    if (!match) continue;
    const source = path.join(root, entry.name, `adr-${match[1]}-visual.mjs`);
    if (existsSync(source)) sources.push(source);
  }
  return sources.sort();
}

export async function generateDiagrams({ root = adrRoot, check = false } = {}) {
  const problems = [];
  const stale = [];
  const written = [];
  for (const source of diagramSources(root)) {
    const relative = path.relative(root, source);
    const { default: diagram } = await import(pathToFileURL(source).href);
    const issues = validateDiagram(diagram, relative);
    if (issues.length > 0) {
      problems.push(...issues);
      continue;
    }
    const target = source.replace(/\.mjs$/u, ".svg");
    const svg = renderDiagram(diagram);
    let current;
    try {
      current = readFileSync(target, "utf8");
    } catch {
      current = undefined;
    }
    if (current === svg) continue;
    if (check) {
      stale.push(path.relative(root, target));
    } else {
      writeFileSync(target, svg);
      written.push(path.relative(root, target));
    }
  }
  return { problems, stale, written };
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  const { problems, stale, written } = await generateDiagrams({ check });
  if (problems.length > 0) {
    console.error(`ADR diagram sources are invalid:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  if (stale.length > 0) {
    console.error(
      `ADR diagrams are out of date; run bun scripts/generate-adr-diagrams.mjs:\n- ${stale.join("\n- ")}`,
    );
    process.exit(1);
  }
  for (const file of written) console.log(`Wrote docs/adr/${file}`);
  if (check) console.log("ADR diagrams match their sources.");
}
