import { router } from "expo-router";

/** The one way to start a post, from the tab bar, a free time or an empty screen. */
export function openComposer(params?: {
  /** The calendar day the post is for, as YYYY-MM-DD. */
  day?: string;
  /** An exact time to schedule it for, as an ISO date. */
  at?: string;
}) {
  router.push({ pathname: "/compose", params: params ?? {} });
}

/** Leaves the composer. One opened by a link has no page behind it, so the app opens instead. */
export function closeComposer() {
  if (router.canGoBack()) router.back();
  else router.replace("/");
}
