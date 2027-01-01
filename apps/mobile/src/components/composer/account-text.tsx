import { View } from "react-native";

import { AccountImageFit } from "@/components/account-image-fit";
import { PostEditor, type PostEditorHandle } from "@/components/post-editor";
import { BodyText } from "@/components/ui";
import { accountTextFields, currentPost } from "@/lib/composer/composer-state";
import type { ComposerDraft } from "@/lib/composer/use-composer-draft";
import type { ResolvedDestinationCapability } from "@/lib/destination-readiness";
import { platformLabel } from "@/lib/format";
import {
  accountHasOwnText,
  mobileRenditionTextValue,
  renditionImages,
} from "@/lib/publication-renditions";
import type { MobileAccount } from "@/lib/queries";
import { useNativeTheme } from "@/theme";

/** What one account says. It follows the shared words until something here is changed. */
export function AccountText({
  account,
  accountId,
  autoFocus,
  capability,
  disabled,
  draft,
  editor,
  platform,
}: {
  account?: MobileAccount;
  accountId: string;
  autoFocus: boolean;
  capability?: ResolvedDestinationCapability;
  disabled: boolean;
  draft: ComposerDraft;
  editor: React.Ref<PostEditorHandle>;
  platform: string;
}) {
  const { spacing } = useNativeTheme().manifest;
  const { snapshot, imageChoices, setImageChoices, markEditorDirty } = draft;
  const post = currentPost(draft);
  const edits = draft.renditionTextEdits[accountId];
  const rendition = snapshot.renditions?.find((item) => item.social_account_id === accountId);
  const profile = rendition?.output_profile || capability?.output_profile || "";
  const images = rendition
    ? renditionImages(rendition)
    : [
        ...new Map(
          (snapshot.segments ?? [])
            .flatMap((source) => source.media ?? [])
            .filter((media) => media.mime_type?.startsWith("image/"))
            .map((media) => [media.id, media]),
        ).values(),
      ];
  const postingAs = capability?.posting_as?.trim();
  return (
    <View style={{ gap: spacing.medium }}>
      <BodyText>
        {[
          account?.alias?.trim() || account?.account_username || platformLabel(platform),
          postingAs && `posts to ${postingAs}`,
          accountHasOwnText(post, accountId, edits) ? "own text" : "same text as All",
        ]
          .filter(Boolean)
          .join(" · ")}
      </BodyText>
      {accountTextFields(draft, accountId).map((field, index) => (
        <PostEditor
          // A field is renamed by its first save, and the keyboard has to stay up through that.
          key={index}
          large
          autoFocus={autoFocus && index === 0}
          handle={index === 0 ? editor : undefined}
          disabled={disabled}
          value={
            draft.annotatedRenditionEdits[accountId]?.[field.key] ??
            mobileRenditionTextValue(post, accountId, field.key, edits?.[field.key] ?? field.value)
          }
          accountId={accountId}
          platform={platform}
          accountKind={account?.account_kind}
          instanceURL={account?.instance_url}
          workspaceId={snapshot.workspace_id}
          label={`Text ${index + 1} for ${platformLabel(platform)}`}
          placeholder={`What ${platformLabel(platform)} says`}
          onChange={(value) => {
            markEditorDirty();
            draft.setAnnotatedRenditionEdits((current) => ({
              ...current,
              [accountId]: { ...current[accountId], [field.key]: value },
            }));
            draft.setRenditionTextEdits((current) => ({
              ...current,
              [accountId]: { ...current[accountId], [field.key]: value.body },
            }));
          }}
        />
      ))}
      {images.map((media) => (
        <AccountImageFit
          key={`${accountId}:${profile}:${media.id}`}
          accountId={accountId}
          media={media}
          profile={profile}
          settings={rendition?.settings ?? {}}
          choice={imageChoices[`${accountId}:${media.id}`]}
          onChange={(choice) => {
            if (choice.selected || imageChoices[`${accountId}:${media.id}`]?.selected)
              markEditorDirty();
            setImageChoices((current) => ({ ...current, [`${accountId}:${media.id}`]: choice }));
          }}
        />
      ))}
    </View>
  );
}
