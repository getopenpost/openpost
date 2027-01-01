import { router } from "expo-router";
import { useState, type ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";

import { IconTile } from "@/components/icon-tile";
import { NativeText } from "@/components/native-text";
import { PressableRow, PressableSurface, RowGroup } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText, Button } from "@/components/ui";
import { openAccountSettings } from "@/lib/account-settings";
import { platformLabel } from "@/lib/format";
import { currentWorkspaceId } from "@/lib/queries";
import type { Need } from "@/lib/today-view";
import { appearanceLayoutPresentation, useNativeTheme } from "@/theme";

import { openPost } from "./up-next";

/** What only this person can settle, each with the way to settle it. */
export function NeedsYou({
  more,
  needs,
  onReturn,
}: {
  more: "inbox" | "posts" | null;
  needs: readonly Need[];
  /** Account settings were open in the browser, so the day may have changed. */
  onReturn: () => void;
}) {
  const { colors } = useNativeTheme().manifest;
  const [problem, setProblem] = useState("");
  async function reconnect(accountId: string) {
    setProblem("");
    try {
      await openAccountSettings(accountId, currentWorkspaceId());
      onReturn();
    } catch {
      setProblem("Could not open account settings. Try again.");
    }
  }
  return (
    <View>
      <RowGroup title="Needs you">
        {needs.map((need) => (
          <NeedRow key={need.key} need={need} onReconnect={(id) => void reconnect(id)} />
        ))}
        {more ? (
          <PressableRow
            chevron
            title="See all"
            onPress={() =>
              more === "inbox"
                ? router.push("/inbox")
                : router.push({ pathname: "/posts", params: { view: "queue" } })
            }
          />
        ) : null}
      </RowGroup>
      {problem ? (
        <BodyText accessibilityRole="alert" style={{ color: colors.error, marginTop: 8 }}>
          {problem}
        </BodyText>
      ) : null}
    </View>
  );
}

function NeedRow({ need, onReconnect }: { need: Need; onReconnect: (accountId: string) => void }) {
  if (need.kind === "failed") {
    const { reconnect } = need;
    return (
      <Row
        tile={<IconTile icon={reconnect ? "disconnected" : "warning"} tone="danger" />}
        title={need.title}
        detail={need.detail}
        onPress={() => openPost(need.publication)}
        action={
          reconnect ? { label: "Reconnect", onPress: () => onReconnect(reconnect) } : undefined
        }
      />
    );
  }
  if (need.kind === "blocked")
    return (
      <Row
        tile={<IconTile icon="clock" tone="amber" />}
        title={need.title}
        detail={need.detail}
        onPress={() => openPost(need.publication)}
      />
    );
  if (need.kind === "reply") {
    const { author_handle, author_name, body, id, platform } = need.person;
    return (
      <Row
        tile={<IconTile icon="chat" tone="violet" />}
        title={`Reply to ${author_name || author_handle || "a comment"}`}
        detail={body.trim() ? `“${body.trim()}”` : `A comment on ${platformLabel(platform)}`}
        onPress={() => router.push({ pathname: "/inbox/comment/[id]", params: { id } })}
      />
    );
  }
  const { counterpart_handle, counterpart_name, id, last_message_preview } = need.conversation;
  return (
    <Row
      tile={<IconTile icon="chat" tone="blue" />}
      title={`Reply to ${counterpart_name || counterpart_handle || "a message"}`}
      detail={last_message_preview.trim() ? `“${last_message_preview.trim()}”` : "An attachment"}
      onPress={() => router.push({ pathname: "/inbox/[id]", params: { id } })}
    />
  );
}

function Row({
  action,
  detail,
  onPress,
  tile,
  title,
}: {
  action?: { label: string; onPress: () => void };
  detail: string;
  onPress: () => void;
  tile: ReactNode;
  title: string;
}) {
  const { colors, typography } = useNativeTheme().manifest;
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  return (
    <View
      style={{
        alignItems: stacked ? "stretch" : "center",
        flexDirection: stacked ? "column" : "row",
        paddingEnd: action ? 14 : 0,
        paddingBottom: action && stacked ? 14 : 0,
      }}
    >
      <PressableSurface
        accessibilityLabel={`${title}. ${detail}`}
        onPress={onPress}
        containerStyle={stacked ? undefined : { flex: 1, minWidth: 0 }}
        style={{
          alignItems: "center",
          flexDirection: "row",
          gap: 12,
          paddingHorizontal: 14,
          paddingVertical: 13,
        }}
      >
        {tile}
        <View style={{ flex: 1, minWidth: 0 }}>
          <NativeText
            numberOfLines={stacked ? 4 : 2}
            style={[
              typography.labelLarge,
              { color: colors.onSurface, fontSize: 15, lineHeight: 20 },
            ]}
          >
            {title}
          </NativeText>
          <BodyText numberOfLines={stacked ? 3 : 1}>{detail}</BodyText>
        </View>
        {action ? null : (
          <ThemeIcon role="disclosure" size={18} tintColor={colors.onSurfaceVariant} />
        )}
      </PressableSurface>
      {action ? (
        <Button
          title={action.label}
          intent="ordinary"
          accessibilityHint="Opens account settings in the browser"
          onPress={action.onPress}
        />
      ) : null}
    </View>
  );
}
