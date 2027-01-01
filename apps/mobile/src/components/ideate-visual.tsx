import { useEffect, useEffectEvent, useState } from "react";
import { View } from "react-native";
import type { ScreenshotDocument } from "@openpost/query-catalog";
import { MediaImage } from "./media-image";
import { BodyText, Button } from "./ui";
import { useNativeTheme } from "@/theme";
import { previewMeme, previewTemplate } from "@/lib/ideate/visual";

type Loaded = {
  signature: string;
  base64: string;
  mime: "png" | "jpeg";
  aspectRatio: number;
};

export function IdeateVisual({
  workspaceId,
  document,
  altText,
  onReady,
  hidden,
  variant,
}: {
  workspaceId: string;
  document: ScreenshotDocument;
  altText?: string;
  onReady: (ready: boolean) => void;
  hidden: boolean;
  variant?: string;
}) {
  const { shape } = useNativeTheme().manifest;
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>();
  const [error, setError] = useState("");
  const signature = JSON.stringify([workspaceId, document]);
  const reportReady = useEffectEvent(onReady);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      if (document.meme) {
        const base64 = await previewMeme(workspaceId, document, controller.signal);
        if (!controller.signal.aborted)
          setLoaded({ signature, base64, mime: "png", aspectRatio: 1 });
        return;
      }
      const preview = await previewTemplate(workspaceId, document, controller.signal);
      if (!controller.signal.aborted)
        setLoaded({
          signature,
          base64: preview.base64,
          mime: "jpeg",
          aspectRatio: preview.width > 0 && preview.height > 0 ? preview.width / preview.height : 1,
        });
    })().catch((cause) => {
      if (!controller.signal.aborted) {
        const message = cause instanceof Error ? cause.message : "Could not draw this picture";
        setError(message);
      }
    });
    return () => {
      controller.abort();
      reportReady(false);
    };
    // The document is keyed by its JSON so an identical document is not re-requested.
  }, [signature, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (loaded?.signature !== signature) return;
    reportReady(true);
  }, [loaded, signature]);
  if (error)
    return (
      <View style={{ gap: 8 }}>
        {variant ? <BodyText>{variant}</BodyText> : null}
        <BodyText accessibilityRole="alert">{error}</BodyText>
        <Button
          title="Try again"
          intent="quiet"
          onPress={() => {
            setError("");
            setAttempt((value) => value + 1);
          }}
        />
      </View>
    );
  if (hidden) return null;
  if (loaded?.signature !== signature)
    return <BodyText accessibilityLiveRegion="polite">Drawing the picture</BodyText>;
  return (
    <View style={{ gap: 8 }}>
      {variant ? <BodyText>{variant}</BodyText> : null}
      <MediaImage
        uri={`data:image/${loaded.mime};base64,${loaded.base64}`}
        contentFit="contain"
        style={{ width: "100%", aspectRatio: loaded.aspectRatio, borderRadius: shape.medium }}
        accessibilityLabel={altText || document.title}
      />
    </View>
  );
}
