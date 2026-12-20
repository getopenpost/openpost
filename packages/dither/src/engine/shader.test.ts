import { afterEach, expect, test } from "bun:test";
import { mountDitherShader } from "./shader";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});

function mount(failure?: "throw" | "null" | "compile" | "allocation") {
  const frames = new Set<number>();
  let id = 0;
  let draws = 0;
  const observers: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
  class Observer {
    observe() {}
    disconnect() {}
  }
  const motion = Object.assign(new EventTarget(), { matches: false });
  const gl = new Proxy(
    {
      createShader: () => (failure === "compile" ? null : {}),
      createProgram: () => ({}),
      createTexture: () => (failure === "allocation" ? null : {}),
      createBuffer: () => ({}),
      getShaderParameter: () => true,
      getProgramParameter: () => true,
      drawArrays: () => draws++,
    },
    { get: (target, key) => Reflect.get(target, key) ?? (() => {}) },
  );
  const canvas = Object.assign(new EventTarget(), {
    dataset: {},
    style: {},
    remove() {},
    getContext(type: string) {
      if (type !== "webgl" || failure === "null") return null;
      if (failure === "throw") throw new DOMException("WebGL disabled", "SecurityError");
      return gl;
    },
  });
  const globals = {
    window: { matchMedia: () => motion },
    document: Object.assign(new EventTarget(), {
      visibilityState: "visible",
      createElement: (tag: string) => (tag === "canvas" ? canvas : { style: {}, remove() {} }),
    }),
    getComputedStyle: () => ({ width: "100px", height: "50px" }),
    ResizeObserver: Observer,
    MutationObserver: Observer,
    IntersectionObserver: class extends Observer {
      constructor(callback: (typeof observers)[number]) {
        super();
        observers.push(callback);
      }
    },
    requestAnimationFrame: () => {
      frames.add(++id);
      return id;
    },
    cancelAnimationFrame: (frame: number) => frames.delete(frame),
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    cleanup.push(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }

  const root = { dataset: {}, append() {} } as unknown as HTMLElement;
  const options = { field: "float field(vec2 uv, vec2 res, float t) { return t; }", cell: 2 };
  const shader = mountDitherShader(root, options);
  cleanup.push(shader.destroy);
  const visible = (isIntersecting: boolean) => {
    for (const notify of observers) notify([{ isIntersecting }]);
  };
  visible(true);
  return {
    canvas,
    motion,
    visible,
    update: (animate = true) => shader.update({ ...options, animate }),
    rebuild: (broken: boolean) => {
      failure = broken ? "compile" : undefined;
      shader.update({ ...options, field: broken ? "invalid" : options.field });
    },
    snapshot: () => [root.dataset.state, frames.size, draws],
  };
}

for (const failure of ["throw", "null", "compile", "allocation"] as const) {
  test(`WebGL startup failure (${failure}) stays idle across updates`, () => {
    const shader = mount(failure);
    expect(shader.snapshot()).toEqual(["fallback", 0, 0]);
    shader.update();
    expect(shader.snapshot()).toEqual(["fallback", 0, 0]);
  });
}

test("a failed rebuild drops the previous frame until the field is fixed", () => {
  const shader = mount();
  expect(shader.snapshot()).toEqual(["running", 1, 1]);
  shader.rebuild(true);
  expect(shader.snapshot()).toEqual(["fallback", 0, 1]);
  shader.rebuild(false);
  expect(shader.snapshot()).toEqual(["running", 1, 2]);
});

test("context loss suspends frames until restoration and respects motion preferences", () => {
  const shader = mount();
  const lost = new Event("webglcontextlost", { cancelable: true });
  shader.canvas.dispatchEvent(lost);
  expect(lost.defaultPrevented).toBe(true);
  expect(shader.snapshot()).toEqual(["fallback", 0, 1]);
  shader.update();
  expect(shader.snapshot()).toEqual(["fallback", 0, 1]);
  shader.canvas.dispatchEvent(new Event("webglcontextrestored"));
  expect(shader.snapshot()).toEqual(["running", 1, 2]);
  shader.motion.matches = true;
  shader.motion.dispatchEvent(new Event("change"));
  expect(shader.snapshot().slice(0, 2)).toEqual(["static", 0]);
  shader.update(false);
  shader.motion.matches = false;
  shader.motion.dispatchEvent(new Event("change"));
  expect(shader.snapshot().slice(0, 2)).toEqual(["static", 0]);
  shader.visible(false);
  expect(shader.snapshot().slice(0, 2)).toEqual(["fallback", 0]);
});
