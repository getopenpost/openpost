import { useEffect, useState } from "react";
import { AccessibilityInfo, Clipboard, type StyleProp, type ViewStyle } from "react-native";

import { Button } from "@/components/ui";
import { errorHaptic, successHaptic } from "@/lib/haptics";

/** Writes one short link to the clipboard on request. Nothing ever reads the clipboard. */
export function CopyLinkButton({
  url,
  intent = "quiet",
  style,
}: {
  url: string;
  intent?: React.ComponentProps<typeof Button>["intent"];
  style?: StyleProp<ViewStyle>;
}) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 2000);
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <Button
      title={result === "copied" ? "Copied" : result === "failed" ? "Retry copy" : "Copy link"}
      icon={result === "copied" ? "check" : undefined}
      intent={intent}
      accessibilityHint={`Copies ${url}`}
      onPress={() => {
        try {
          Clipboard.setString(url);
        } catch {
          setResult("failed");
          void errorHaptic();
          AccessibilityInfo.announceForAccessibility("Could not copy the link. Try again.");
          return;
        }
        setResult("copied");
        void successHaptic();
        AccessibilityInfo.announceForAccessibility("Link copied");
      }}
      style={style}
    />
  );
}
