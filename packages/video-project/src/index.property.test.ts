/// <reference types="node" />
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  VideoProjectMutationOutbox,
  createCapturedVideoProjectDocument,
  createCapturedVideoProjectDocumentFromAssets,
  portableVideoProjectDocument,
  videoProjectMutationOperations,
  type MutationDeliveryResult,
  type PendingVideoProjectMutation,
  type VideoProjectMutationOperation,
} from "./index";

// The same cases on every run. OPENPOST_PBT_SEED=<n> explores others.
const seed = Number(process.env.OPENPOST_PBT_SEED) || 0x5eed1234;
const settings = { seed, numRuns: 100 };

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const deviceKeys = ["currentFrame", "zoomLevel", "selection", "rootFolderHandle", "panelLayout"];
const deviceKey = fc.constantFrom(...deviceKeys);
// The server refuses an empty path segment, so authored keys are never empty.
const key = fc.oneof(
  fc.constantFrom("a", "b", "id", "~", "/", "~0", "~1", "a/b", "m~n", "0", "toString", "é"),
  fc.string({ minLength: 1, maxLength: 3 }),
);
const { json } = fc.letrec<{ json: Json; object: JsonObject }>((tie) => ({
  json: fc.oneof(
    { maxDepth: 2, withCrossShrink: true },
    fc.constantFrom<Json[]>(null, true, false, 0, 1, 1.5, "", "one", "two"),
    fc.array(tie("json"), { maxLength: 3 }),
    tie("object"),
  ),
  object: fc.dictionary(key, tie("json"), { maxKeys: 3 }),
}));
const properties = fc.dictionary(key, json, { maxKeys: 3 });
const items = fc
  .uniqueArray(fc.constantFrom("one", "two", "three"), { maxLength: 3 })
  .chain((ids) => fc.tuple(...ids.map((id) => properties.map((entry) => ({ ...entry, id })))));
const document = fc
  .tuple(properties, properties, fc.record({ items, tracks: fc.oneof(items, json) }))
  .map(([project, timeline, collections]): JsonObject => ({
    ...project,
    id: "project",
    timeline: { ...timeline, ...collections },
  }));

/** Every object with its keys in another order, as Go's sorted json.Marshal returns it. */
function reversed(value: Json): Json {
  if (Array.isArray(value)) return value.map(reversed);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([name, child]) => [name, reversed(child)]),
  );
}

/** What the server does with a batch: applyJSONPointer in services/videoprojects. */
function applyOperations(source: Json, operations: readonly VideoProjectMutationOperation[]): Json {
  let result = structuredClone(source);
  for (const { path, kind, value } of operations) {
    const parts = path
      .slice(1)
      .split("/")
      .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
    const update = (node: Json, [part, ...rest]: string[]): Json => {
      if (!part || node === null || typeof node !== "object") throw new Error(`refused ${path}`);
      const entries = new Map(Object.entries(node));
      if ((rest.length > 0 || kind === "delete") && !entries.has(part))
        throw new Error(`refused ${path}`);
      if (rest.length > 0) entries.set(part, update(entries.get(part)!, rest));
      else if (kind === "delete") entries.delete(part);
      // The wire carries JSON.
      else entries.set(part, JSON.parse(JSON.stringify(value)));
      return Array.isArray(node) ? [...entries.values()] : Object.fromEntries(entries);
    };
    result = update(result, parts);
  }
  return result;
}

describe("project mutations", () => {
  it("take the server from the previous document to the next one", async () => {
    await fc.assert(
      fc.property(document, document, (previous, next) => {
        const operations = videoProjectMutationOperations(previous, next);
        expect(applyOperations(previous, operations)).toEqual(next);
      }),
      settings,
    );
  });

  it("follow an edit of one clip property and nothing else", async () => {
    await fc.assert(
      fc.property(document, key, json, (previous, name, value) => {
        fc.pre(name !== "id");
        const next = structuredClone(previous);
        const timeline = next.timeline as { items: JsonObject[] };
        timeline.items = [{ id: "clip", [name]: null }];
        const edited = structuredClone(next);
        (edited.timeline as typeof timeline).items = [{ id: "clip", [name]: value }];
        const operations = videoProjectMutationOperations(next, edited);
        expect(operations.map(({ target }) => target)).toEqual(
          value === null ? [] : [`item:clip.${name}`],
        );
      }),
      settings,
    );
  });

  it("ignore the order of object keys", async () => {
    await fc.assert(
      fc.property(document, (value) => {
        expect(videoProjectMutationOperations(value, reversed(value) as JsonObject)).toEqual([]);
      }),
      settings,
    );
  });

  it("leave metadata alone when the server returns it with sorted keys", () => {
    expect(
      videoProjectMutationOperations(
        { metadata: { width: 1920, height: 1080 } },
        { metadata: { height: 1080, width: 1920 } },
      ),
    ).toEqual([]);
  });
});

it("strips device state at every depth and keeps everything else", async () => {
  const scatter = (value: Json, noise: readonly [string, Json][]): Json => {
    if (Array.isArray(value)) return value.map((child) => scatter(child, noise));
    if (value === null || typeof value !== "object") return value;
    return {
      ...Object.fromEntries(noise),
      ...Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, scatter(child, noise)]),
      ),
    };
  };
  await fc.assert(
    fc.property(document, fc.array(fc.tuple(deviceKey, json)), (authored, noise) => {
      const portable = portableVideoProjectDocument(scatter(authored, noise) as JsonObject);
      expect(portable).toEqual(authored);
      expect(portableVideoProjectDocument(portable)).toEqual(portable);
    }),
    settings,
  );
});

describe("captured recordings", () => {
  const measure = fc.oneof(
    fc.constantFrom(NaN, Infinity, -Infinity, -1, -0, 0, 1, 0.5, 1e-9, 1 / 60, 1 / 30, 1e15),
    fc.constantFrom(0.999_999_4, 0.999_999_5, 0.999_999_9, 1.000_000_1, Number.MAX_VALUE),
    fc.double({ min: 0, max: 1 }),
    fc.double({ min: 0, max: 7200 }),
    fc.double(),
  );
  const asset = fc.record({
    id: fc.uuid(),
    kind: fc.constantFrom("screen" as const, "camera" as const, "microphone" as const),
    fileName: fc.constant("take.webm"),
    durationSeconds: measure,
    startOffsetSeconds: measure,
    width: measure,
    height: measure,
    preparation: fc.record(
      {
        source_range: fc.record({
          start_seconds: measure,
          end_seconds: measure,
        }),
        crop: fc.record({
          x: measure,
          y: measure,
          width: measure,
          height: measure,
        }),
        rotation: fc.constantFrom(0 as const, 90 as const, 180 as const, 270 as const),
        gain: measure,
        muted: fc.boolean(),
      },
      { requiredKeys: [] },
    ),
  });

  function expectPlayable(project: {
    duration: number;
    metadata: { width: number; height: number; fps: number };
    timeline: { items: readonly object[] };
  }) {
    // Rejects NaN and Infinity anywhere: JSON would store them as null.
    expect(JSON.parse(JSON.stringify(project))).toEqual(
      JSON.parse(JSON.stringify(project, finite)),
    );
    let end = 0;
    for (const item of project.timeline.items as {
      from: number;
      durationInFrames: number;
      sourceStart: number;
      sourceEnd: number;
      sourceDuration: number;
      volume: number;
      transform?: { width: number; height: number };
      crop?: { top: number; right: number; bottom: number; left: number };
    }[]) {
      expect(item.from).toBeGreaterThanOrEqual(0);
      expect(item.sourceStart).toBeGreaterThanOrEqual(0);
      expect(item.durationInFrames).toBeGreaterThanOrEqual(1);
      expect(item.sourceEnd - item.sourceStart).toBe(item.durationInFrames);
      expect(item.sourceEnd).toBeLessThanOrEqual(item.sourceDuration);
      expect(item.volume).toBeGreaterThanOrEqual(0);
      for (const frame of [item.from, item.sourceStart, item.sourceEnd, item.sourceDuration])
        expect(Number.isSafeInteger(frame)).toBe(true);
      if (item.crop && item.transform) {
        for (const edge of Object.values(item.crop)) expect(edge).toBeGreaterThanOrEqual(0);
        expect(item.crop.left + item.crop.right).toBeLessThan(1);
        expect(item.crop.top + item.crop.bottom).toBeLessThan(1);
        expect(item.transform.width).toBeGreaterThanOrEqual(1);
        expect(item.transform.height).toBeGreaterThanOrEqual(1);
      }
      end = Math.max(end, item.from + item.durationInFrames);
    }
    expect(project.duration).toBe(end / project.metadata.fps);
    expect(project.metadata.width).toBeGreaterThan(0);
    expect(project.metadata.height).toBeGreaterThan(0);
  }
  const finite = (_key: string, value: unknown) =>
    typeof value === "number" && !Number.isFinite(value) ? "not finite" : value;

  it("stay playable for any measurements a device reports", async () => {
    await fc.assert(
      fc.property(fc.array(asset, { minLength: 1, maxLength: 3 }), (assets) => {
        const project = { id: "recording", name: "Take", createdAt: 1 };
        expectPlayable(createCapturedVideoProjectDocument({ ...project, ...assets[0]! }));
        expectPlayable(createCapturedVideoProjectDocumentFromAssets({ ...project, assets }));
      }),
      settings,
    );
  });

  it.each([
    ["starts at the far edge", { x: 0.9999999, y: 0, width: 0.5, height: 1 }],
    ["is thinner than the stored precision", { x: 0.5, y: 0, width: 1e-9, height: 1 }],
  ])("keep a sliver of the picture when the crop %s", (_name, crop) => {
    const [item] = createCapturedVideoProjectDocument({
      id: "clip",
      name: "Clip",
      fileName: "clip.mp4",
      durationSeconds: 1,
      width: 1920,
      height: 1080,
      preparation: { crop },
    }).timeline.items;
    expect(item!.crop.left + item!.crop.right).toBeLessThan(1);
    expect(item!.crop.left).toBeCloseTo(crop.x, 5);
  });
});

describe("mutation outbox", () => {
  type Pending = PendingVideoProjectMutation;
  interface Model {
    queue: Pending[];
    /** Results the current drain has collected, or null when nothing is draining. */
    results: MutationDeliveryResult[] | null;
  }
  interface Real {
    outbox: VideoProjectMutationOutbox;
    stored: Pending[];
    delivery: {
      entry: Pending;
      resolve: (result: MutationDeliveryResult) => void;
      reject: (error: Error) => void;
    } | null;
    drained: { results?: MutationDeliveryResult[]; error?: unknown } | null;
    drain: Promise<unknown> | null;
  }
  const project = (entry: Pending) => `${entry.batch.workspace_id}/${entry.projectId}`;
  const identity = (entry: Pending) => `${project(entry)}/${entry.batch.mutation_id}`;
  /** Lets every storage step that can run finish; deliveries wait for a command. */
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  function expectAgreement(model: Model, real: Real) {
    expect(real.stored).toEqual(model.queue);
    expect(real.delivery?.entry).toEqual(model.results ? model.queue[0] : undefined);
    expect(real.drain !== null).toBe(model.results !== null);
  }

  class Enqueue implements fc.AsyncCommand<Model, Real> {
    constructor(readonly entries: Pending[]) {}
    check = () => true;
    async run(model: Model, real: Real) {
      await Promise.all(this.entries.map((entry) => real.outbox.enqueue(structuredClone(entry))));
      await settle();
      for (const entry of this.entries) {
        if (!model.queue.some((queued) => identity(queued) === identity(entry)))
          model.queue.push(structuredClone(entry));
      }
      expectAgreement(model, real);
    }
    toString = () => `enqueue(${this.entries.map(identity).join(", ")})`;
  }

  class Drain implements fc.AsyncCommand<Model, Real> {
    check = () => true;
    async run(model: Model, real: Real) {
      const drain = real.outbox.drain(
        (entry) =>
          new Promise((resolve, reject) => {
            expect(real.delivery).toBeNull();
            real.delivery = { entry: structuredClone(entry), resolve, reject };
          }),
      );
      if (model.results) {
        expect(drain).toBe(real.drain);
        return;
      }
      real.drained = null;
      real.drain = drain;
      drain.then(
        (results) => Object.assign(real, { drained: { results }, drain: null }),
        (error: unknown) => Object.assign(real, { drained: { error }, drain: null }),
      );
      await settle();
      if (model.queue.length > 0) model.results = [];
      else expect(real.drained).toEqual({ results: [] });
      expectAgreement(model, real);
    }
    toString = () => "drain";
  }

  class Answer implements fc.AsyncCommand<Model, Real> {
    constructor(
      readonly outcome: "applied" | "conflict" | "offline",
      readonly revision: number,
    ) {}
    check = (model: Readonly<Model>) => model.results !== null;
    async run(model: Model, real: Real) {
      const { resolve, reject } = real.delivery!;
      real.delivery = null;
      const error = new Error("offline");
      const result: MutationDeliveryResult =
        this.outcome === "conflict"
          ? {
              outcome: "conflict",
              revision: this.revision,
              conflictId: "conflict",
            }
          : { outcome: "applied", revision: this.revision };
      if (this.outcome === "offline") reject(error);
      else resolve(result);
      await settle();

      if (this.outcome === "offline") {
        model.queue[0]!.attempts += 1;
        model.results = null;
        expect(real.drained?.error).toBe(error);
      } else {
        const settled = model.queue.shift()!;
        if (this.outcome === "applied") {
          for (const entry of model.queue)
            if (project(entry) === project(settled)) entry.batch.base_revision = this.revision;
        }
        model.results!.push(result);
        if (model.queue.length === 0) {
          expect(real.drained).toEqual({ results: model.results });
          model.results = null;
        }
      }
      expectAgreement(model, real);
    }
    toString = () => `${this.outcome}(${this.revision})`;
  }

  it("delivers each edit once and in order, whatever happens around it", async () => {
    const entry = fc
      .record({
        projectId: fc.constantFrom("launch", "teaser"),
        workspace_id: fc.constantFrom("home", "work"),
        mutation_id: fc.constantFrom("a", "b", "c", "d"),
        base_revision: fc.nat(9),
        queuedAt: fc.nat(9),
      })
      .map(({ projectId, queuedAt, ...batch }): Pending => ({
        projectId,
        queuedAt,
        attempts: 0,
        batch: { ...batch, operations: [] },
      }));
    const commands = fc.commands<Model, Real, false>(
      [
        fc.array(entry, { minLength: 1, maxLength: 3 }).map((entries) => new Enqueue(entries)),
        fc.constant(new Drain()),
        fc
          .tuple(
            fc.constantFrom("applied", "conflict", "offline"),
            fc.integer({ min: 10, max: 99 }),
          )
          .map(([outcome, revision]) => new Answer(outcome, revision)),
      ],
      { maxCommands: 24, size: "+1" },
    );
    await fc.assert(
      fc.property(commands, async (sequence) => {
        const setup = () => {
          const real: Real = {
            stored: [],
            delivery: null,
            drained: null,
            drain: null,
            outbox: new VideoProjectMutationOutbox({
              load: async () => structuredClone(real.stored),
              save: async (entries) => {
                real.stored = structuredClone(entries);
              },
            }),
          };
          return {
            model: { queue: [], results: null } satisfies Model as Model,
            real,
          };
        };
        await fc.asyncModelRun(setup, sequence);
      }),
      settings,
    );
  });
});
