import { SvgXml, type SvgProps } from "react-native-svg";

import { resolveNativeProtectedIcon, type NativeProtectedIconRole } from "@/theme/protected-icons";

export interface ProtectedIconProps extends Omit<
  SvgProps,
  | "accessibilityElementsHidden"
  | "accessibilityLabel"
  | "accessibilityRole"
  | "accessible"
  | "color"
  | "height"
  | "importantForAccessibility"
  | "role"
  | "width"
> {
  readonly label?: string;
  readonly role: NativeProtectedIconRole;
  readonly size?: number;
  readonly tintColor?: string;
}

export function ProtectedIcon({
  label,
  role,
  size = 24,
  tintColor = "#000000",
  ...props
}: ProtectedIconProps) {
  const glyph = resolveNativeProtectedIcon(role);
  const xml = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${glyph.viewBox}">${glyph.body}</svg>`;
  return (
    <SvgXml
      {...props}
      accessibilityElementsHidden={label ? undefined : true}
      accessibilityLabel={label}
      accessibilityRole={label ? "image" : undefined}
      accessible={Boolean(label)}
      color={tintColor}
      focusable={false}
      height={size}
      importantForAccessibility={label ? "yes" : "no-hide-descendants"}
      width={size}
      xml={xml}
    />
  );
}
