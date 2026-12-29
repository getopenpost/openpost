import { useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { Card, BodyText, Button, ContentTitle } from "./ui";
import { MediaImage } from "./media-image";
import { IdeateVisual } from "./ideate-visual";
import { saveIdeateVisual } from "@/lib/ideate/visual";
import type { components } from "@openpost/api-contract";
import type { PostOption } from "@/lib/ideate/api";
import { useNativeTheme } from "@/theme";
import { platformLabel } from "@/lib/format";

export function IdeateOption({
  option,
  workspaceId,
  busy,
  selecting,
  sources,
  onUse,
}: {
  option: PostOption;
  workspaceId: string;
  busy: boolean;
  selecting: boolean;
  sources: readonly components["schemas"]["ResolvedSource"][];
  onUse: (
    option: PostOption,
    render: (current: () => boolean) => Promise<{ account_id: string; media_id: string }[]>,
  ) => void;
}) {
  const { spacing, colors } = useNativeTheme().manifest;
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [ready, setReady] = useState<Set<string>>(new Set());
  const saved = useRef(new Map<string, string>());
  const destinations = useMemo(() => option.destinations ?? [], [option.destinations]);
  const primary = destinations.find((destination) => destination.media.document) ?? destinations[0];
  const recipes = useMemo(() => {
    const unique = new Map<string, (typeof destinations)[number]>();
    for (const destination of destinations) {
      if (!destination.media.document) continue;
      const key = JSON.stringify(destination.media.document);
      if (!unique.has(key)) unique.set(key, destination);
    }
    return [...unique];
  }, [destinations]);
  const primaryText =
    primary?.segments?.map((segment) => segment.body).join("\n\n") ?? option.canonical_text;
  const variants = destinations.filter(
    (destination) =>
      destination.account_id !== primary?.account_id &&
      (destination.segments?.map((segment) => segment.body).join("\n\n") !== primaryText ||
        JSON.stringify(destination.media) !== JSON.stringify(primary?.media)),
  );
  const needed = destinations.filter(
    (destination) =>
      destination.media.treatment === "attach_video" ||
      destination.media.treatment === "attach_image",
  );
  async function render(current: () => boolean) {
    const media: { account_id: string; media_id: string }[] = [];
    for (const destination of destinations) {
      const document = destination.media.document;
      if (!document) continue;
      const altText = destination.media.alt_text ?? "";
      const key = JSON.stringify([document, altText]);
      let id = saved.current.get(key);
      if (!id) {
        id = await saveIdeateVisual(workspaceId, { document }, altText, current);
        saved.current.set(key, id);
      }
      media.push({ account_id: destination.account_id, media_id: id });
    }
    return media;
  }
  return (
    <Card style={{ gap: spacing.medium }}>
      <ContentTitle>{option.label}</ContentTitle>
      {primaryText ? (
        <BodyText selectable style={{ color: colors.onSurface }}>
          {primaryText}
        </BodyText>
      ) : null}
      {recipes.map(([key, destination], index) => (
        <IdeateVisual
          key={key}
          document={destination.media.document!}
          workspaceId={workspaceId}
          altText={destination.media.alt_text}
          variant={index > 0 ? platformLabel(destination.platform) : undefined}
          hidden={index > 0 && !versionsOpen}
          onReady={(loaded) => {
            setReady((previous) => {
              if (previous.has(key) === loaded) return previous;
              const next = new Set(previous);
              if (loaded) next.add(key);
              else next.delete(key);
              return next;
            });
          }}
        />
      ))}
      {primary?.media.treatment === "use_source" &&
      primary.media.source_ref?.startsWith("media:") ? (
        <View style={{ gap: spacing.small }}>
          {sources
            .find((source) => source.id === primary.media.source_ref)
            ?.mime_type?.startsWith("image/") ? (
            <MediaImage
              uri={`/media/${primary.media.source_ref.slice(6)}`}
              style={{ width: "100%", aspectRatio: 1 }}
              contentFit="contain"
              accessibilityLabel={primary.media.alt_text || "Attached source"}
            />
          ) : (
            <BodyText>
              {sources.find((source) => source.id === primary.media.source_ref)?.label ||
                "Attached media"}
              {"\n"}
              {primary.media.brief}
            </BodyText>
          )}
        </View>
      ) : null}
      {[
        ...new Set(
          needed.map(
            (destination) =>
              `${destination.media.treatment === "attach_video" ? "Demo video needed" : "Image needed"}\n${destination.media.brief}`,
          ),
        ),
      ].map((requirement) => (
        <BodyText key={requirement}>
          {requirement}
          {"\n"}Attach it to the draft before publishing.
        </BodyText>
      ))}
      {variants.length ? (
        <View style={{ gap: spacing.small }}>
          <Button
            title={versionsOpen ? "Hide versions" : "Account versions"}
            intent="quiet"
            accessibilityState={{ expanded: versionsOpen }}
            onPress={() => setVersionsOpen((value) => !value)}
          />
          {versionsOpen
            ? variants.map((destination) => (
                <View key={destination.account_id} style={{ gap: spacing.extraSmall }}>
                  <ContentTitle>{platformLabel(destination.platform)}</ContentTitle>
                  <BodyText selectable>
                    {destination.segments?.map((segment) => segment.body).join("\n\n") ||
                      "Visual only"}
                  </BodyText>
                  {destination.media.brief ? <BodyText>{destination.media.brief}</BodyText> : null}
                </View>
              ))
            : null}
        </View>
      ) : null}
      <Button
        title="Use this post"
        accessibilityLabel={`Use this post, ${option.label}`}
        loading={selecting}
        onPress={() => onUse(option, render)}
        disabled={busy || recipes.some(([key]) => !ready.has(key))}
      />
    </Card>
  );
}
