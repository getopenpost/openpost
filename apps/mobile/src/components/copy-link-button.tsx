import { useEffect, useState } from "react";
import { AccessibilityInfo, Clipboard, type StyleProp, type ViewStyle } from "react-native";

import { Button } from "@/components/ui";
import { successHaptic } from "@/lib/haptics";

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
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      title={copied ? "Copied" : "Copy link"}
      icon={copied ? "check" : undefined}
      intent={intent}
      accessibilityHint={`Copies ${url}`}
      onPress={() => {
        Clipboard.setString(url);
        setCopied(true);
        void successHaptic();
        AccessibilityInfo.announceForAccessibility("Link copied");
      }}
      style={style}
    />
  );
}
