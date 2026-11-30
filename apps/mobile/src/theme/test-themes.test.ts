// Test support only. Named *.test.ts so knip excludes it from the production project.
import { createBuiltinThemeContract, DEFAULT_BUILTIN_THEME_ID } from "./builtins";
import type { NativeResolvedThemeContract, NativeThemeScheme } from "./contract";

export function createTestThemeContract({
  themeId,
  identity = `${themeId}@1`,
  workspaceId = "workspace-1",
  revision,
  primary,
}: {
  themeId: string;
  identity?: string;
  workspaceId?: string;
  revision?: string;
  primary?: string;
}): NativeResolvedThemeContract {
  const base = createBuiltinThemeContract({
    familyId: DEFAULT_BUILTIN_THEME_ID,
    identity,
    workspaceId,
  });
  const manifests: Record<string, unknown> = {};
  for (const scheme of Object.keys(base.manifests) as NativeThemeScheme[]) {
    const manifest = base.manifests[scheme]!;
    manifests[scheme] = {
      ...manifest,
      id: `${themeId}-${scheme}-${revision ?? base.revision}`,
      familyId: themeId,
      colors: primary ? { ...manifest.colors, primary } : manifest.colors,
    };
  }
  return {
    ...base,
    themeId,
    displayName: themeId,
    revision: revision ?? base.revision,
    manifests: manifests as NativeResolvedThemeContract["manifests"],
  };
}
