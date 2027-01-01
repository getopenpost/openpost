import { useEffect, useState } from "react";
import { AccessibilityInfo, Clipboard } from "react-native";

import { errorHaptic, successHaptic } from "@/lib/haptics";

const SAID_MS = 2_000;

/** Copies one short link, and says for a moment that it did. Nothing ever reads the clipboard. */
export function useCopyLink(url: string) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), SAID_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  function copy() {
    try {
      Clipboard.setString(url);
    } catch {
      void errorHaptic();
      AccessibilityInfo.announceForAccessibility("Could not copy the link. Try again.");
      return;
    }
    setCopied(true);
    void successHaptic();
    AccessibilityInfo.announceForAccessibility("Link copied");
  }
  return { copied, copy };
}
