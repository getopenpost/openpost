import { View } from "react-native";
import { AccountAvatar } from "@/components/account-avatar";
import { Bubble } from "@/components/inbox/bubble";
import { MediaImage } from "@/components/media-image";
import { BodyText } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import type { Comment } from "@/lib/inbox/api";
import { itemName } from "@/lib/inbox/item-name";
import { useNativeTheme } from "@/theme";

const AVATAR = 34;
/** Where the words start, so what belongs to them lines up. */
export const COMMENT_INDENT = AVATAR + 8;

/** One comment of a public thread: who, when, and their words on their side. */
export function CommentBubble({ item }: { item: Comment }) {
  const { shape, typography } = useNativeTheme().manifest;
  const own = item.is_ours;
  const name = own ? "You" : itemName(item);
  const date = formatDateTime(item.remote_created_at || item.created_at);
  const body = item.deleted_at
    ? "This comment was deleted."
    : item.body || (item.kind === "review" ? "Rating without written feedback" : "");
  const images = item.deleted_at
    ? []
    : (item.attachments ?? []).filter(({ type }) => type === "image");
  return (
    <View
      style={{
        alignSelf: own ? "flex-end" : "flex-start",
        flexDirection: "row",
        gap: COMMENT_INDENT - AVATAR,
        maxWidth: "90%",
      }}
    >
      {own ? null : (
        <AccountAvatar
          name={name}
          platform={item.platform}
          avatarUrl={item.author_avatar_url}
          size={AVATAR}
        />
      )}
      <View style={{ flexShrink: 1, gap: 4 }}>
        <BodyText
          style={[
            typography.labelMedium,
            { marginHorizontal: 4, textAlign: own ? "right" : "auto" },
          ]}
        >
          {`${name} · ${date}`}
        </BodyText>
        <Bubble body={body} own={own}>
          {images.map((image, index) => (
            <MediaImage
              key={index}
              uri={image.url}
              accessibilityLabel={image.name || "Comment attachment"}
              contentFit="contain"
              style={{ borderRadius: shape.small, height: 180, maxWidth: "100%", width: 220 }}
            />
          ))}
        </Bubble>
        {item.hidden ? (
          <BodyText style={[typography.labelMedium, { marginHorizontal: 4 }]}>
            Hidden on the network
          </BodyText>
        ) : null}
      </View>
    </View>
  );
}
