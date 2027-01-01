import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";

/** A start slower than this shows that the app is working instead of holding the splash. */
const LONGEST_SPLASH_MS = 2_000;
const FADE_MS = 160;

let revealed = false;

export function holdSplash() {
  SplashScreen.setOptions({ duration: FADE_MS, fade: true });
  void SplashScreen.preventAutoHideAsync();
}

/** The splash stays until the first real screen is drawn, so nothing flashes in between. */
export function useRevealApp(ready: boolean) {
  useEffect(() => {
    if (revealed) return;
    const reveal = () => {
      revealed = true;
      SplashScreen.hide();
    };
    if (!ready) {
      const timer = setTimeout(reveal, LONGEST_SPLASH_MS);
      return () => clearTimeout(timer);
    }
    // One frame commits the screen, the next one has drawn it.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(reveal);
    });
    return () => cancelAnimationFrame(frame);
  }, [ready]);
}
