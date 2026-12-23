import { getContext, setContext } from "svelte";
import { dismissTopLayer } from "../back-to-close.svelte.js";

const key = Symbol("layer");

/** Root wrappers share whether they are open, so their content can be thrown away. */
export const setLayerContext = (isOpen: () => boolean) => setContext(key, isOpen);

export const getLayerContext = () => getContext<(() => boolean) | undefined>(key) ?? (() => false);

/** Closes the layer as Escape would. Returns false when it stays open. */
export function getLayerDismiss(): () => boolean {
  const isOpen = getLayerContext();
  return () => {
    dismissTopLayer();
    return !isOpen();
  };
}
