import { ActivityIndicator, useWindowDimensions } from "react-native";

import { NativeText } from "@/components/native-text";
import { Card } from "@/components/ui";
import { useNativeTheme } from "@/theme";

const LARGEST = 52;
const SMALLEST = 26;
/** The widest letters of the display faces, with the space between them, per point of size. */
const LETTER_WIDTH = 0.82;
const MAX_WIDTH = 560;

/** The code to type in the browser, as large as the card allows. */
export function PairingCode({ code }: { code: string }) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const room = Math.min(useWindowDimensions().width, MAX_WIDTH) - 4 * (spacing.large + 2);
  const fontSize = Math.max(
    SMALLEST,
    Math.min(LARGEST, room / (Math.max(code.length, 1) * LETTER_WIDTH)),
  );
  return (
    <Card style={{ alignItems: "center", justifyContent: "center", minHeight: 128 }}>
      {code ? (
        <NativeText
          accessibilityLabel={`Pairing code ${code}`}
          // Sized to the card already, so Dynamic Type would only cut it.
          maxFontSizeMultiplier={1}
          numberOfLines={1}
          selectable
          style={[
            typography.displayLarge,
            {
              color: colors.onSurface,
              fontSize,
              fontVariant: ["tabular-nums"],
              letterSpacing: 2,
              lineHeight: Math.ceil(fontSize * 1.2),
            },
          ]}
        >
          {code}
        </NativeText>
      ) : (
        <ActivityIndicator color={colors.onSurfaceVariant} />
      )}
    </Card>
  );
}
