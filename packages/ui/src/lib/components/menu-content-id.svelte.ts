/**
 * Bits UI 2.19 renders menu content with an empty `id`, although triggers point
 * `aria-controls` at it and typeahead only runs when the focused row's content
 * matches that id. Keep the element's id equal to the id Bits tracks.
 */
export function keepMenuContentId(getRef: () => HTMLElement | null, getId: () => string) {
  $effect(() => {
    const element = getRef();
    const id = getId();
    if (element && element.id !== id) element.id = id;
  });
}
