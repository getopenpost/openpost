import { MediaQuery } from "svelte/reactivity";

/**
 * Screens that get the phone layout: narrow ones, and a phone held sideways, which is wide enough
 * for a sidebar but too short for one. The `md` and `max-md` variants in the app's stylesheet use
 * the same boundary.
 */
export const PHONE_LAYOUT = "(width < 48rem) or ((width < 64rem) and (height < 30rem))";

export class IsMobile extends MediaQuery {
  constructor() {
    super(PHONE_LAYOUT);
  }
}
