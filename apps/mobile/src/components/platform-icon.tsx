import { NativeText } from "@/components/native-text";
import { SvgXml } from "react-native-svg";
import platformMarks from "@/lib/platform-marks.json";
import { ThemeIcon } from "@/components/theme-icon";
import { useNativeTheme } from "@/theme";

const marks: Readonly<Record<string, string>> = platformMarks;

function platformMarkKey(platform: string): string {
  return platform
    .split(":")[0]
    .toLowerCase()
    .replace(/^twitter$/, "x");
}

export function platformIconSupportsBadge(platform: string): boolean {
  return platformMarkKey(platform) !== "youtube";
}

export function PlatformIcon({
  color,
  platform,
  size = 22,
}: {
  color?: string;
  platform: string;
  size?: number;
}) {
  const { colors } = useNativeTheme().manifest;
  const key = platformMarkKey(platform);
  if (key === "youtube")
    return <NativeText style={{ color: color ?? colors.onSurface }}>YouTube</NativeText>;
  const xml = marks[key];
  if (!xml) return <ThemeIcon role="account" size={size} tintColor={color} />;
  return (
    <SvgXml
      xml={xml}
      width={size}
      height={size}
      color={color ?? colors.onSurface}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}
