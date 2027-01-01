import { Platform, Text, useWindowDimensions } from "react-native";

export function NativeText({ style, ...props }: React.ComponentProps<typeof Text>) {
  const { fontScale } = useWindowDimensions();
  // Let iOS choose the line box for Dynamic Type instead of clipping scaled glyphs. The key
  // measures the text again when its size changes while the screen is open.
  return (
    <Text
      key={fontScale}
      {...props}
      style={[style, Platform.OS === "ios" && fontScale > 1 && { lineHeight: undefined }]}
    />
  );
}
