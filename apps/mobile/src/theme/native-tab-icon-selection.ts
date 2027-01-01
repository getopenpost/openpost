import type { NativeThemeManifest } from "./contract";
import { completeNativeThemeManifestIconPack } from "./icons";

export type NativeTabIconRole = "today" | "calendar" | "analytics" | "compose";

export function resolveNativeThemeNavigationIconPack(manifest: NativeThemeManifest) {
  return completeNativeThemeManifestIconPack(manifest);
}
