import { NativeTabs } from "expo-router/unstable-native-tabs";

import { useUnreadCount } from "@/lib/inbox/use-unread-count";
import { openComposer } from "@/lib/open-composer";
import { useWorkspaceCapabilities } from "@/lib/queries";
import { navigationPresentation, useNativeTheme } from "@/theme";
import { resolveNativeThemeNavigationIcon } from "@/theme/native-tab-icons";

/**
 * The system tab bar, so it is Liquid Glass where the phone has it. It sets no background of its
 * own. Writing sits in the separate circle the system keeps for the search role; the tab is
 * disabled because it opens the composer instead of a screen of its own.
 */
export function TabShell() {
  const { manifest } = useNativeTheme();
  const canEdit = Boolean(useWorkspaceCapabilities()?.can_edit);
  const unread = useUnreadCount();
  const { defaultColor } = navigationPresentation(manifest);
  const selectedColor = manifest.colors.link;
  const { fontFamily, fontWeight } = manifest.typography.labelMedium;
  const label = { fontFamily, fontWeight, fontSize: 11 };
  return (
    <NativeTabs
      badgeBackgroundColor={manifest.colors.error}
      iconColor={{ default: defaultColor, selected: selectedColor }}
      labelStyle={{
        default: { ...label, color: defaultColor },
        selected: { ...label, color: selectedColor },
      }}
      minimizeBehavior="never"
      tintColor={selectedColor}
    >
      <NativeTabs.Trigger name="today">
        <NativeTabs.Trigger.Label>Today</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          renderingMode="template"
          src={resolveNativeThemeNavigationIcon(manifest, "today")}
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="posts">
        <NativeTabs.Trigger.Label>Posts</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          renderingMode="template"
          src={resolveNativeThemeNavigationIcon(manifest, "calendar")}
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="inbox">
        <NativeTabs.Trigger.Label>Inbox</NativeTabs.Trigger.Label>
        {unread > 0 ? (
          <NativeTabs.Trigger.Badge>
            {unread > 99 ? "99+" : String(unread)}
          </NativeTabs.Trigger.Badge>
        ) : null}
        <NativeTabs.Trigger.Icon
          renderingMode="template"
          src={resolveNativeThemeNavigationIcon(manifest, "inbox")}
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="analytics">
        <NativeTabs.Trigger.Label>Analytics</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          renderingMode="template"
          src={resolveNativeThemeNavigationIcon(manifest, "analytics")}
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger
        name="write"
        role="search"
        disabled
        hidden={!canEdit}
        listeners={{ tabPress: () => openComposer() }}
      >
        <NativeTabs.Trigger.Label>Write</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          renderingMode="template"
          src={resolveNativeThemeNavigationIcon(manifest, "compose")}
        />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}

/** The system already keeps the last row of a list above its bar. */
export function useTabBarSpace(): number {
  return 0;
}
