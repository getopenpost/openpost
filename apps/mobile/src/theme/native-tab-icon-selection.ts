import type { NativeThemeManifest } from "./contract";
import { completeNativeThemeManifestIconPack } from "./icons";

export type NativeTabIconRole = "drafts" | "calendar" | "queue" | "videoProjects" | "analytics";

export function resolveNativeThemeNavigationIconPack(manifest: NativeThemeManifest) {
  return completeNativeThemeManifestIconPack(manifest);
}
