import { getContext, hasContext, setContext } from "svelte";

const SHARED_PROVIDER = Symbol("openpost-tooltip-provider");

/** Marks a subtree as covered by one shared tooltip provider. */
export function markSharedTooltipProvider(): void {
  setContext(SHARED_PROVIDER, true);
}

/** True when an ancestor already provides tooltip timing, so a tooltip joins its group. */
export function hasSharedTooltipProvider(): boolean {
  return hasContext(SHARED_PROVIDER) && getContext<boolean>(SHARED_PROVIDER) === true;
}
