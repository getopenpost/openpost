import { useWindowDimensions, View } from "react-native";

import { WorkspaceAvatar } from "@/components/account-avatar";
import { BodyText, PageTitle } from "@/components/ui";
import type { useWorkspaces } from "@/lib/queries";
import { appearanceLayoutPresentation, useNativeTheme } from "@/theme";

type Workspace = NonNullable<ReturnType<typeof useWorkspaces>["data"]>[number];

/** Where you are and who you are, as the largest thing in the menu. */
export function WorkspaceHead({
  email,
  host,
  workspace,
}: {
  email?: string;
  /** Said for a server of one's own only. */
  host: string;
  workspace: Workspace | undefined;
}) {
  const { spacing } = useNativeTheme().manifest;
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  return (
    <View
      style={{
        alignItems: stacked ? "flex-start" : "center",
        flexDirection: stacked ? "column" : "row",
        gap: spacing.large,
        paddingHorizontal: 4,
      }}
    >
      <WorkspaceAvatar
        name={workspace?.name ?? ""}
        avatarUrl={workspace?.avatar_url}
        color={workspace?.color}
        size={76}
      />
      <View style={{ flex: stacked ? undefined : 1, gap: 2, minWidth: 0 }}>
        <PageTitle numberOfLines={3}>{workspace?.name || "Workspace"}</PageTitle>
        {email ? <BodyText>{email}</BodyText> : null}
        {host ? <BodyText>{host}</BodyText> : null}
      </View>
    </View>
  );
}
