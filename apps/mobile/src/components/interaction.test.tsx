import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, type ReactElement, type ReactNode } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

let fontScale = 1;
let reduceMotion = false;
const motionListeners = new Set<(reduced: boolean) => void>();
const haptics: string[] = [];
const timings: number[] = [];

/** Calls function children the way React Native does, and keeps every prop inspectable. */
function Pressable({ children }: { children: (state: { pressed: boolean }) => ReactNode }) {
  return children({ pressed: false });
}

const backListeners: (() => boolean)[] = [];
/** The newest listener hears it first, and the next one only when that one lets it through. */
const pressBack = () => act(async () => void [...backListeners].reverse().some((hear) => hear()));

mock.module("react-native", () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => reduceMotion,
    addEventListener: (_: string, listener: (reduced: boolean) => void) => {
      motionListeners.add(listener);
      return { remove: () => motionListeners.delete(listener) };
    },
  },
  ActivityIndicator: "ActivityIndicator",
  Animated: {
    View: "Animated.View",
    Value: class {
      interpolate() {
        return 0;
      }
      addListener() {}
      removeListener() {}
      setValue() {}
      stopAnimation() {}
    },
    timing: () => ({ start() {} }),
  },
  BackHandler: {
    addEventListener: (_: string, listener: () => boolean) => {
      backListeners.push(listener);
      return { remove: () => backListeners.splice(backListeners.indexOf(listener), 1) };
    },
  },
  Easing: { exp: null, out: () => null },
  Platform: { OS: "ios" },
  Pressable,
  StyleSheet: {
    absoluteFill: {},
    create: <T,>(styles: T) => styles,
    hairlineWidth: 0.5,
  },
  Text: "Text",
  TextInput: "TextInput",
  useColorScheme: () => "light",
  useWindowDimensions: () => ({ fontScale, height: 800, width: 390 }),
  View: "View",
}));
mock.module("react-native-reanimated", () => {
  const Easing = { cubic: null, out: () => null };
  return {
    default: { View: "Animated.View" },
    Easing,
    useAnimatedStyle: (style: () => object) => style(),
    useReducedMotion: () => reduceMotion,
    useSharedValue: (initial: number) => {
      let value = initial;
      return { get: () => value, set: (next: number) => (value = next), value };
    },
    withTiming: (target: number) => {
      timings.push(target);
      return target;
    },
  };
});
mock.module("react-native-svg", () => ({ SvgXml: "SvgXml" }));
mock.module("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: 0 }),
}));
mock.module("react-native-keyboard-controller", () => ({
  KeyboardAwareScrollView: "KeyboardAwareScrollView",
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0 } }),
}));
mock.module("@swmansion/react-native-bottom-sheet", () => ({
  ModalBottomSheet: "ModalBottomSheet",
  programmatic: (value: number) => ({ programmatic: true, value }),
}));
mock.module("expo-image", () => ({ Image: "Image" }));
mock.module("expo-secure-store", () => ({}));
mock.module("@/lib/rich-content-native", () => ({ useAndroidImageKeyboard() {} }));
mock.module("@/lib/haptics", () => ({
  errorHaptic: async () => void haptics.push("error"),
  pressHaptic: async () => void haptics.push("press"),
  selectionHaptic: async () => void haptics.push("selection"),
  successHaptic: async () => void haptics.push("success"),
}));

const { MediaImage } = await import("./media-image");
const { CelebrationBurst } = await import("./celebration-burst");
const { BottomDrawer } = await import("./bottom-drawer");
const { ConfirmDrawer } = await import("./confirm-drawer");
const { PressableRow, RadioRow, RowGroup } = await import("./pressable-row");
const { Segments } = await import("./segments");
const { EmptyState } = await import("./ui");

Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  cancelAnimationFrame() {},
  requestAnimationFrame: () => 0,
});
let renderer: ReactTestRenderer | undefined;

async function render(element: ReactElement) {
  await act(async () => {
    if (renderer) renderer.update(element);
    else renderer = create(element);
  });
  return renderer!.root;
}
function pressables(root: ReactTestInstance) {
  return root.findAllByType(Pressable);
}
function pressable(root: ReactTestInstance, label: string) {
  const match = pressables(root).find((node) => text(node).includes(label));
  if (!match) throw new Error(`No pressable shows ${label}`);
  return match;
}
function text(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(text).join(" ");
}
async function press(node: ReactTestInstance) {
  await act(async () => {
    node.props.onPressIn?.({});
    node.props.onPressOut?.({});
    node.props.onPress?.({});
  });
}
function style(node: ReactTestInstance, pressed = false): Record<string, unknown> {
  const value = node.props.style;
  const flat = [typeof value === "function" ? value({ pressed }) : value].flat(5);
  return Object.assign({}, ...flat.filter(Boolean));
}

beforeEach(() => {
  fontScale = 1;
  reduceMotion = false;
  haptics.length = 0;
  timings.length = 0;
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
});

test("a row announces all of its text once and confirms the press", async () => {
  const onPress = mock();
  const root = await render(
    <PressableRow title="Media" detail="Photos and video" value="12" onPress={onPress} />,
  );
  const row = pressable(root, "Media");
  expect(row.props.accessibilityLabel).toBe("Media, Photos and video, 12");
  expect(row.props.accessibilityRole).toBe("button");
  expect(style(row).minHeight).toBeGreaterThanOrEqual(48);
  expect(style(row, true).backgroundColor).not.toBe(style(row).backgroundColor);
  await press(row);
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(haptics).toEqual(["press"]);
  expect(timings).toEqual([0.985, 1]);
});

test("a row never scales once reduced motion is on, even when it changes mid-session", async () => {
  const root = await render(<PressableRow title="Media" onPress={() => {}} />);
  await act(async () => motionListeners.forEach((listener) => listener(true)));
  await press(pressable(root, "Media"));
  expect(timings).toEqual([]);
  expect(haptics).toEqual(["press"]);
});

test("controls mounted after a motion change respect the current setting", async () => {
  await render(<PressableRow title="First" onPress={() => {}} />);
  await act(async () => motionListeners.forEach((listener) => listener(true)));
  const root = await render(
    <>
      <PressableRow title="First" onPress={() => {}} />
      <PressableRow title="New" onPress={() => {}} />
    </>,
  );
  await press(pressable(root, "New"));
  expect(timings).toEqual([]);
});

test("a choice exposes its state only through the radio role", async () => {
  const root = await render(
    <RowGroup accessibilityLabel="Analytics" accessibilityRole="radiogroup">
      <RadioRow title="Decline" selected onPress={() => {}} />
      {null}
      <RadioRow title="Allow" selected={false} busy onPress={() => {}} />
    </RowGroup>,
  );
  const [decline, allow] = pressables(root);
  expect(decline.props.accessibilityLabel).toBe("Decline");
  expect(decline.props.accessibilityRole).toBe("radio");
  expect(decline.props.accessibilityState).toMatchObject({ checked: true, busy: false });
  expect(allow.props.accessibilityState).toMatchObject({ checked: false, busy: true });
  await press(decline);
  expect(haptics).toEqual([]);
  await press(allow);
  expect(haptics).toEqual(["selection"]);
});

async function renderSegments(selected: string, onSelect: (value: string) => void = () => {}) {
  return render(
    <Segments
      values={[
        { value: "drafts", label: "Drafts" },
        { value: "queue", label: "Queue" },
      ]}
      selected={selected}
      onSelect={onSelect}
    />,
  );
}
async function layoutSegments(root: ReactTestInstance) {
  await act(async () =>
    pressables(root).forEach((tab, index) =>
      tab.props.onLayout({
        nativeEvent: { layout: { height: 48, width: 100 + index, x: index * 110, y: 0 } },
      }),
    ),
  );
}

test("segments slide to a new selection and tick only when it changes", async () => {
  const onSelect = mock();
  let root = await renderSegments("drafts", onSelect);
  await layoutSegments(root);
  expect(timings).toEqual([]);
  await press(pressable(root, "Drafts"));
  expect(haptics).toEqual([]);
  await press(pressable(root, "Queue"));
  expect(haptics).toEqual(["selection"]);
  expect(onSelect).toHaveBeenLastCalledWith("queue");
  root = await renderSegments("queue", onSelect);
  expect(timings).toEqual([110, 0, 101, 48]);
  expect(pressables(root).map((tab) => tab.props.accessibilityState.selected)).toEqual([
    false,
    true,
  ]);
});

test("segments jump straight to the selection with reduced motion", async () => {
  reduceMotion = true;
  await layoutSegments(await renderSegments("drafts"));
  await renderSegments("queue");
  expect(timings).toEqual([]);
});

function sheet(root: ReactTestInstance) {
  return root.find((node) => (node.type as unknown) === "ModalBottomSheet");
}
function drawer(compact: boolean) {
  return (
    <BottomDrawer compact={compact} open title="Menu" onDismiss={() => {}}>
      {null}
    </BottomDrawer>
  );
}

test("a compact drawer sizes to its content and the default keeps the full height", async () => {
  expect(sheet(await render(drawer(true))).props.detents).toEqual([0, "content"]);
  expect(sheet(await render(drawer(false))).props.detents).toEqual([0, 720]);
});

test("Android's back closes the newest sheet, never the page under it or a running action", async () => {
  const leavePage = mock(() => true);
  const onDismiss = mock();
  const menu = (open: boolean, dismissible = true) => (
    <BottomDrawer dismissible={dismissible} open={open} title="Menu" onDismiss={onDismiss}>
      {null}
    </BottomDrawer>
  );
  await render(menu(false));
  backListeners.unshift(leavePage);
  await render(menu(true));
  await pressBack();
  expect(onDismiss).toHaveBeenCalledTimes(1);
  await render(menu(true, false));
  await pressBack();
  expect(onDismiss).toHaveBeenCalledTimes(1);
  expect(leavePage).not.toHaveBeenCalled();
  await render(menu(false));
  await pressBack();
  expect(leavePage).toHaveBeenCalledTimes(1);
  backListeners.splice(0);
});

test("a confirmation stays open while it runs, reports failure, then closes on success", async () => {
  const attempts: { reject: (cause: Error) => void; resolve: () => void }[] = [];
  const onDismiss = mock();
  const root = await render(
    <ConfirmDrawer
      open
      title="Delete draft?"
      confirmLabel="Delete"
      errorMessage="Could not delete the draft."
      onConfirm={() => new Promise<void>((resolve, reject) => attempts.push({ reject, resolve }))}
      onDismiss={onDismiss}
    />,
  );
  const confirm = pressable(root, "Delete").props.onPress;
  await act(async () => {
    confirm();
    confirm();
  });
  expect(attempts).toHaveLength(1);
  expect(sheet(root).props.detents[0]).toEqual({ programmatic: true, value: 0 });
  expect(pressable(root, "Cancel").props.disabled).toBe(true);

  await act(async () => attempts[0].reject(new Error("offline")));
  expect(text(root)).toContain("Could not delete the draft.");
  expect(onDismiss).not.toHaveBeenCalled();
  expect(haptics).toContain("error");
  expect(haptics).not.toContain("success");

  await press(pressable(root, "Delete"));
  expect(text(root)).not.toContain("Could not delete the draft.");
  await act(async () => attempts[1].resolve());
  expect(onDismiss).toHaveBeenCalledTimes(1);
  expect(haptics).toContain("success");
});

test("an empty state offers its next action", async () => {
  const onPress = mock();
  const root = await render(
    <EmptyState title="No links yet" action={{ label: "New link", onPress }} />,
  );
  await press(pressable(root, "New link"));
  expect(onPress).toHaveBeenCalledTimes(1);
});

test("turning on reduced motion stops an active celebration without replaying it", async () => {
  const root = await render(<CelebrationBurst trigger={1} />);
  expect(root.children.length).toBeGreaterThan(0);
  await act(async () => motionListeners.forEach((listener) => listener(true)));
  expect(root.children).toHaveLength(0);
  await act(async () => motionListeners.forEach((listener) => listener(false)));
  expect(root.children).toHaveLength(0);
  await render(<CelebrationBurst trigger={2} />);
  expect(root.children.length).toBeGreaterThan(0);
});

test("a recycled preview ignores a late failure from the previous image", async () => {
  const onError = mock();
  const root = await render(<MediaImage uri="file:///old.png" onError={onError} />);
  const image = () => root.find((node) => (node.type as unknown) === "Image");
  const failOld = image().props.onError;
  await render(<MediaImage uri="file:///new.png" onError={onError} />);
  await act(async () => failOld());
  expect(onError).not.toHaveBeenCalled();
  expect(image().props.source.uri).toBe("file:///new.png");
  await act(async () => image().props.onError());
  expect(onError).toHaveBeenCalledTimes(1);
});
