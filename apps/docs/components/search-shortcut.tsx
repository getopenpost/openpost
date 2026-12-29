"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

export function SearchShortcut() {
  const apple = useSyncExternalStore(
    subscribe,
    () => /Mac|iPhone|iPad|iPod/.test(navigator.platform),
    () => false,
  );
  return <kbd>{apple ? "⌘" : "Ctrl"} K</kbd>;
}
