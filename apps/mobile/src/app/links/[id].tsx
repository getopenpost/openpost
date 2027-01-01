import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Linking, ScrollView, View } from "react-native";

import { usePendingAction } from "@/lib/use-pending-action";
import { CopyLinkButton } from "@/components/copy-link-button";
import { LinkReport } from "@/components/link-report";
import { BodyText, Button, PageTitle, Screen } from "@/components/ui";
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
          gap: spacing.extraLarge,
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.extraLarge,
        }}
      >
        {link ? (
          <View style={{ gap: spacing.small }}>
            <PageTitle>{link.title || shortLinkLabel(link.short_url)}</PageTitle>
            {link.title ? (
              <BodyText selectable style={{ color: colors.onSurface }}>
                {shortLinkLabel(link.short_url)}
              </BodyText>
            ) : null}
            <BodyText selectable numberOfLines={2}>
              {shortLinkLabel(link.destination)}
            </BodyText>
            {state ? <BodyText>{state}</BodyText> : null}
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: spacing.small,
                paddingTop: spacing.small,
              }}
            >
              <CopyLinkButton url={link.short_url} intent="focal" style={{ flexGrow: 1 }} />
              <Button
                title="Open destination"
                intent="ordinary"
                style={{ flexGrow: 1 }}
                accessibilityRole="link"
                loading={pending}
                onPress={() =>
                  void run(async () => {
                    setOpenError(false);
                    // Opening the destination directly keeps this visit out of the clicks.
                    await Linking.openURL(link.destination).catch(() => setOpenError(true));
                  })
                }
              />
            </View>
            {openError ? (
              <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
                Could not open this destination.
              </BodyText>
            ) : null}
          </View>
        ) : null}
        <LinkReport linkId={id} accounts={accounts.data ?? []} />
      </ScrollView>
    </Screen>
  );
}
