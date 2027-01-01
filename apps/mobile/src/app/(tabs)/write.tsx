import { Redirect } from "expo-router";

/** Holds the write button's place in the tab bar. Pressing it opens the composer over the tabs. */
export default function WriteTab() {
  return <Redirect href="/(tabs)/today" />;
}
