import { useWindowDimensions, View } from "react-native";

import { AccountAvatar } from "@/components/account-avatar";
import { MediaImage } from "@/components/media-image";
import { NativeText } from "@/components/native-text";
import { PostStatus } from "@/components/posts/post-status";
import { PressableSurface } from "@/components/pressable-row";
import { BodyText, Button, IconButton } from "@/components/ui";
import { textCardImages } from "@/lib/delivery-media";
import { networkUrl, opensNetwork } from "@/lib/failed-destinations";
import { accountHandle, formatDateTime, platformLabel, STATUS_LABEL } from "@/lib/format";
import { openLink, webAddress } from "@/lib/open-link";
import { attachmentRequirement, renditionImages } from "@/lib/publication-renditions";
import type { MobileAccount, PublicationListItem } from "@/lib/queries";
import { refusedPartMessages } from "@/lib/refused-parts";
import { appearanceLayoutPresentation, useNativeTheme } from "@/theme";

type Rendition = NonNullable<PublicationListItem["renditions"]>[number];

/** One network of a post: how it stands, its link or its fix, and its own version when opened. */
export function DestinationRow({
  account,
  canEdit,
  expanded,
  onReconnect,
  onToggle,
  rendition,
}: {
  account?: MobileAccount;
  canEdit: boolean;
  expanded: boolean;
  onReconnect: (accountId: string) => void;
  onToggle: () => void;
  rendition: Rendition;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  const platform = platformLabel(rendition.platform);
  const label = accountHandle(
    account?.account_username,
    platform,
    rendition.platform,
    account?.alias,
  );
  const status = <PostStatus status={rendition.status} />;
  const openUrl = opensNetwork(rendition) ? networkUrl(rendition) : "";
  const reconnects =
    canEdit && rendition.status === "failed" && rendition.error_action === "reconnect";
  const messages = refusedPartMessages(rendition);
  return (
    <View style={{ paddingHorizontal: spacing.medium }}>
      <View style={{ alignItems: "center", flexDirection: "row", gap: spacing.extraSmall }}>
        <PressableSurface
          accessibilityLabel={`${platform}, ${label}, ${STATUS_LABEL[rendition.status] ?? rendition.status}`}
          accessibilityState={{ expanded }}
          containerStyle={{ flex: 1 }}
          onPress={onToggle}
          style={{
            alignItems: "center",
            flexDirection: "row",
            gap: spacing.medium,
            minHeight: 60,
            paddingVertical: 10,
          }}
        >
          <AccountAvatar
            name={label}
            platform={rendition.platform}
            avatarUrl={account?.account_avatar_url}
          />
          <View style={{ flex: 1, minWidth: 0 }}>
            <NativeText
              numberOfLines={stacked ? 2 : 1}
              style={[typography.labelLarge, { color: colors.onSurface }]}
            >
              {label}
            </NativeText>
            {label !== platform ? <BodyText>{platform}</BodyText> : null}
            {stacked ? status : null}
          </View>
          {stacked ? null : status}
        </PressableSurface>
        {webAddress(rendition.external_url) ? (
          <IconButton
            label={`View the post on ${platform}`}
            role="link"
            onPress={() => void openLink(rendition.external_url!)}
          />
        ) : null}
      </View>
      {rendition.error_message || messages.length || reconnects || openUrl ? (
        <View style={{ gap: spacing.small, paddingBottom: spacing.medium }}>
          {rendition.error_message ? (
            <BodyText
              selectable
              style={{
                color: rendition.status === "publishing" ? colors.onSurfaceVariant : colors.error,
              }}
            >
              {rendition.error_message}
              {rendition.error_retry_at
                ? `\n${rendition.status === "publishing" ? "Next check" : "Retrying"} ${formatDateTime(rendition.error_retry_at)}`
                : ""}
            </BodyText>
          ) : null}
          {messages.map((message) => (
            <BodyText key={message} selectable>
              {message}
            </BodyText>
          ))}
          {reconnects ? (
            <Button
              title="Reconnect"
              intent="ordinary"
              accessibilityLabel={`Reconnect ${platform}: ${label}`}
              accessibilityHint="Opens account settings in the browser"
              onPress={() => onReconnect(rendition.social_account_id)}
            />
          ) : null}
          {openUrl ? (
            <Button
              title={`Open ${platform}`}
              intent="ordinary"
              accessibilityLabel={`Open ${platform}: ${label}`}
              onPress={() => void openLink(openUrl)}
            />
          ) : null}
        </View>
      ) : null}
      {expanded ? <Version rendition={rendition} /> : null}
    </View>
  );
}

function Version({ rendition }: { rendition: Rendition }) {
  const { colors, shape, spacing } = useNativeTheme().manifest;
  const missing = (rendition.segments ?? []).flatMap((segment) => {
    const requirement = attachmentRequirement(segment.settings);
    return requirement &&
      !segment.media?.some((item) => item.mime_type.startsWith(`${requirement.kind}/`))
      ? [{ id: segment.id, ...requirement }]
      : [];
  });
  return (
    <View style={{ gap: spacing.small, paddingBottom: spacing.medium }}>
      <BodyText selectable style={{ color: colors.onSurface }}>
        {rendition.body || "No text"}
      </BodyText>
      {[...textCardImages(rendition), ...renditionImages(rendition)].map((media, index) => (
        <MediaImage
          key={`${media.id}:${index}`}
          uri={media.url}
          size="original"
          accessibilityLabel={media.alt_text || "Post image"}
          contentFit="contain"
          style={{
            aspectRatio: media.width && media.height ? media.width / media.height : 1,
            borderRadius: shape.medium,
            width: "100%",
          }}
        />
      ))}
      {missing.map(({ brief, id, kind }) => (
        <BodyText key={id}>
          {kind === "video" ? "Demo video needed" : "Image needed"}
          {"\n"}
          {brief}
        </BodyText>
      ))}
      {rendition.target_key && rendition.target_key !== rendition.platform ? (
        <BodyText>{rendition.target_key}</BodyText>
      ) : null}
      {rendition.schedule_override ? (
        <BodyText>{formatDateTime(rendition.schedule_override)}</BodyText>
      ) : null}
    </View>
  );
}
