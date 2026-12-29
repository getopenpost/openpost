import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

let reduced: boolean | undefined;
const listeners = new Set<() => void>();
let subscription: ReturnType<typeof AccessibilityInfo.addEventListener> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  subscription ??= AccessibilityInfo.addEventListener("reduceMotionChanged", (next) => {
    reduced = next;
    for (const notify of listeners) notify();
  });
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      subscription?.remove();
      subscription = undefined;
      reduced = undefined;
    }
  };
}

function snapshot() {
  return reduced;
}

/** One native listener also gives newly mounted rows the latest setting. */
export function useReduceMotion(): boolean {
  const atLaunch = useReducedMotion();
  return useSyncExternalStore(subscribe, snapshot, snapshot) ?? atLaunch;
}
