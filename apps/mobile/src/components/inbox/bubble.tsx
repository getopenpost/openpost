import { memo, type ReactNode } from "react";
import { View } from "react-native";
import { MediaImage } from "@/components/media-image";
import { NativeText } from "@/components/native-text";
import { BodyText, Button } from "@/components/ui";
import {
  deliveryError,
  deliveryFailed,
  deliverySettled,
  deliveryStatus,
  isOwnMessage,
  type ThreadRow,
} from "@/lib/inbox/thread";
import { openLink, webAddress } from "@/lib/open-link";
import { useNativeTheme } from "@/theme";

const MAX_RADIUS = 20;
/** The corner next to the same sender's neighbouring message. */
const JOINED_RADIUS = 5;

/** Words on one side of a conversation: theirs at the start, ours at the end. */
export function Bubble({
  accessibilityLabel,
  body,
  children,
  continues = false,
  endsGroup = true,
  own,
}: {
  accessibilityLabel?: string;
  body: string;
  /** Attachments under the words. */
  children?: ReactNode;
  /** Follows another message of the same sender. */
  continues?: boolean;
  endsGroup?: boolean;
  own: boolean;
}) {
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const radius = Math.min(shape.large, MAX_RADIUS);
  const joined = Math.min(radius, JOINED_RADIUS);
  const before = continues ? joined : radius;
  const after = endsGroup ? radius : joined;
  return (
    <View
      style={{
        alignSelf: own ? "flex-end" : "flex-start",
        backgroundColor: own ? colors.primaryContainer : colors.surfaceContainer,
        borderBottomEndRadius: own ? after : radius,
        borderBottomStartRadius: own ? radius : after,
        borderTopEndRadius: own ? before : radius,
        borderTopStartRadius: own ? radius : before,
        gap: spacing.small,
        maxWidth: "100%",
        paddingHorizontal: 14,
        paddingVertical: 9,
      }}
    >
      {body ? (
        <NativeText
          selectable
          accessibilityLabel={accessibilityLabel}
          style={[
            typography.bodyLarge,
            { color: own ? colors.onPrimaryContainer : colors.onSurface, lineHeight: 22 },
          ]}
        >
          {body}
        </NativeText>
      ) : null}
      {children}
    </View>
  );
}

export const MessageBubble = memo(function MessageBubble({
  onRetry,
  row,
}: {
  /** Leave out when the message cannot be sent again safely. */
  onRetry?: (message: ThreadRow["message"]) => void;
  row: ThreadRow;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const { message, divider, endsGroup, grouped, newestOwn, spokenTime } = row;
  const stored = "operationId" in message ? undefined : message;
  const own = isOwnMessage(message);
  const failed = own && deliveryFailed(message);
  const status = own ? deliveryStatus(message) : "";
  const error = failed ? deliveryError(message) : undefined;
  const body = stored?.deleted_at ? "This message was deleted." : message.body;
  return (
    <View style={{ marginTop: grouped ? 3 : spacing.medium }}>
      {divider ? (
        <BodyText
          style={[
            typography.labelMedium,
            { alignSelf: "center", paddingBottom: spacing.medium, paddingTop: spacing.small },
          ]}
        >
          {divider}
        </BodyText>
      ) : null}
      <View style={{ alignSelf: own ? "flex-end" : "flex-start", gap: 4, maxWidth: "82%" }}>
        <Bubble
          accessibilityLabel={[own ? "You" : "", body, spokenTime, status]
            .filter(Boolean)
            .join(", ")}
          body={body}
          continues={grouped}
          endsGroup={endsGroup}
          own={own}
        >
          {stored && !stored.deleted_at ? (
            <MessageAttachments value={stored.attachments_json} />
          ) : null}
        </Bubble>
        {status && (newestOwn || !deliverySettled(message)) ? (
          <BodyText
            style={[
              typography.labelMedium,
              { marginHorizontal: 4, textAlign: "right" },
              failed && { color: colors.error },
            ]}
          >
            {status}
          </BodyText>
        ) : null}
        {error ? (
          <BodyText
            accessibilityRole="alert"
            style={[typography.labelMedium, { marginHorizontal: 4, textAlign: "right" }]}
          >
            {error}
          </BodyText>
        ) : null}
        {failed && onRetry ? (
          <Button
            title="Try again"
            accessibilityHint="Sends the same message without repeating it"
            icon="retry"
            intent="ordinary"
            onPress={() => onRetry(message)}
            style={{ alignSelf: "flex-end" }}
          />
        ) : null}
      </View>
    </View>
  );
});

function MessageAttachments({ value }: { value: string }) {
  const { shape } = useNativeTheme().manifest;
  let attachments: unknown;
  try {
    attachments = JSON.parse(value || "[]");
  } catch {
    return <BodyText>Attachment unavailable</BodyText>;
  }
  if (!Array.isArray(attachments)) return null;
  return (
    <>
      {attachments.map((attachment, index) => {
        if (
          !attachment ||
          typeof attachment !== "object" ||
          typeof attachment.url !== "string" ||
          !webAddress(attachment.url)
        )
          return null;
        return attachment.type === "image" ||
          (typeof attachment.mime_type === "string" &&
            attachment.mime_type.startsWith("image/")) ? (
          <MediaImage
            key={index}
            uri={attachment.url}
            style={{ borderRadius: shape.small, height: 180, maxWidth: "100%", width: 220 }}
            contentFit="contain"
            accessibilityLabel="Message attachment"
          />
        ) : (
          <Button
            key={index}
            title="Open attachment"
            intent="link"
            onPress={() => void openLink(attachment.url)}
          />
        );
      })}
    </>
  );
}
