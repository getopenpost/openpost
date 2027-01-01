import { View } from "react-native";

import { NativeText } from "@/components/native-text";
import { RoleIcon, type IconRole } from "@/components/role-icon";
import { STATUS_LABEL, statusColor } from "@/lib/format";
import { useNativeTheme } from "@/theme";

const STATUS_ICON: Record<string, IconRole> = {
  draft: "edit",
  failed: "error",
  published: "check",
  publishing: "loading",
  ready: "check",
  scheduled: "clock",
};

/** What the server last stored about a post or one of its networks, as a mark and a word. */
export function PostStatus({ status }: { status: string }) {
  const { colors, typography } = useNativeTheme().manifest;
  const color = statusColor(status, colors.status, colors.onSurfaceVariant);
  return (
    <View style={{ alignItems: "center", flexDirection: "row", gap: 5 }}>
      {STATUS_ICON[status] ? (
        <RoleIcon role={STATUS_ICON[status]} size={14} tintColor={color} />
      ) : null}
      <NativeText style={[typography.labelLarge, { color, flexShrink: 1, fontSize: 13 }]}>
        {STATUS_LABEL[status] ?? status}
      </NativeText>
    </View>
  );
}
