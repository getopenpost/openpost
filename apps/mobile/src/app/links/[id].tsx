import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, View } from "react-native";

import { usePendingAction } from "@/lib/use-pending-action";
import { CopyLinkButton } from "@/components/copy-link-button";
import { IconTile } from "@/components/icon-tile";
import { LinkReport } from "@/components/link-report";
import { shareLink } from "@/components/links/share-link";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { BodyText, Button, PageTitle, Screen } from "@/components/ui";
import { openLink } from "@/lib/open-link";
import { useAccounts, useLinkReport, useWorkspaceId } from "@/lib/queries";
import { linkState, shortLinkLabel } from "@/lib/tracked-links";
import { useNativeTheme } from "@/theme";

const STATE_NOTE = {
  active: "",
  paused: "Paused. The link does not open.",
  expired: "Expired. The link does not open.",
  archived: "Archived. The link still works.",
};

export default function LinkScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const workspaceId = useWorkspaceId();
  return <LinkDetail key={`${workspaceId}:${id}`} id={id} />;
}

function LinkDetail({ id }: { id: string }) {
  const { colors, spacing } = useNativeTheme().manifest;
  const accounts = useAccounts();
  // The report's default period shares this cache entry.
  const link = useLinkReport({ link_id: id }).data?.links.find((item) => item.id === id);
  const state = link && STATE_NOTE[linkState(link)];
  const { pending, run } = usePendingAction();
  const [openError, setOpenError] = useState(false);
  return (
    <Screen safeTop={false}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.extraLarge,
        }}
      >
        {link ? (
          <View style={{ gap: spacing.extraSmall, paddingHorizontal: 4 }}>
            <PageTitle>{link.title || shortLinkLabel(link.short_url)}</PageTitle>
            {link.title ? (
              <BodyText selectable style={{ color: colors.onSurface, fontSize: 16 }}>
                {shortLinkLabel(link.short_url)}
              </BodyText>
            ) : null}
            {state ? <BodyText>{state}</BodyText> : null}
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 10,
                marginHorizontal: -4,
                paddingTop: spacing.medium,
              }}
            >
              <CopyLinkButton url={link.short_url} intent="focal" style={{ flexGrow: 1 }} />
              <Button
                title="Share"
                icon="send"
                intent="ordinary"
                style={{ flexGrow: 1 }}
                onPress={() => void shareLink(link.short_url)}
              />
            </View>
          </View>
        ) : null}
        <LinkReport linkId={id} accounts={accounts.data ?? []} />
        {link ? (
          <View style={{ gap: spacing.small }}>
            <RowGroup title="Opens">
              <PressableRow
                accessibilityRole="link"
                accessibilityHint="Opens the page without counting a click"
                chevron
                disabled={pending}
                leading={<IconTile icon="link" tone="green" />}
                title={shortLinkLabel(link.destination)}
                onPress={() =>
                  void run(async () => {
                    setOpenError(false);
                    // Opening the destination directly keeps this visit out of the clicks.
                    await openLink(link.destination).catch(() => setOpenError(true));
                  })
                }
              />
            </RowGroup>
            {openError ? (
              <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
                Could not open this page.
              </BodyText>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
