import { getContext, setContext } from "svelte";

interface PanelContext {
  /** Closes the panel as the user would. False when the panel stays open. */
  requestClose: () => boolean;
}

const key = Symbol("panel");

export const setPanelContext = (context: PanelContext) => setContext(key, context);
export const getPanelContext = () => getContext<PanelContext>(key);
