import * as WebBrowser from "expo-web-browser";
import { Linking } from "react-native";

/**
 * The one way out of the app. Networks and other servers choose many of the
 * addresses we show, and the phone acts on more than web pages, so only a whole
 * http or https address without credentials is opened. `check -- ui-consistency`
 * rejects raw navigation anywhere else.
 */
export function webAddress(address: string | null | undefined): string | undefined {
  const whole = address?.trim();
  if (!whole || !/^https?:\/\//i.test(whole)) return undefined;
  try {
    const { hostname, username, password } = new URL(whole);
    return hostname && !username && !password ? whole : undefined;
  } catch {
    return undefined;
  }
}

function checked(address: string) {
  const target = webAddress(address);
  if (!target) throw new Error("Not a web address");
  return target;
}

/** Hands an address to the app or browser the phone uses for it. */
export async function openLink(address: string) {
  await Linking.openURL(checked(address));
}

/** Opens a page over the app. Resolves once it is closed again on iOS. */
export async function openInApp(address: string) {
  await WebBrowser.openBrowserAsync(checked(address));
}
