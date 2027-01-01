import type { TrackedLink } from "@openpost/query-catalog";
import { useState } from "react";
import { View } from "react-native";

import { BottomDrawer } from "@/components/bottom-drawer";
import { CopyLinkButton } from "@/components/copy-link-button";
import { Segments } from "@/components/segments";
import { BodyText, Button, ContentTitle, TextField } from "@/components/ui";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import type { useLinkLibrary } from "@/lib/queries";
import { linkDomains, linkEligibility, linksRemaining, shortLinkLabel } from "@/lib/tracked-links";
import { captureLinkScope, useCreateLinks } from "@/lib/use-create-links";
import { useNativeTheme } from "@/theme";

import { shareLink } from "./share-link";

/** Shortens one address, then hands over the link that came back. */
export function NewLinkDrawer({
  library,
  onDismiss,
}: {
  library: ReturnType<typeof useLinkLibrary>["data"];
  onDismiss: () => void;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const create = useCreateLinks();
  const domains = linkDomains(library);
  const [destination, setDestination] = useState("");
  const [title, setTitle] = useState("");
  const [domain, setDomain] = useState(domains[0] ?? "");
  const [created, setCreated] = useState<TrackedLink | null>(null);
  const entered = destination.trim();
  const url = !entered || /^[a-z][a-z\d+.-]*:/i.test(entered) ? entered : `https://${entered}`;
  const valid = linkEligibility(url, []) !== "blocked";
  const full = linksRemaining(library) === 0;

  function submit() {
    if (create.isPending || !valid || !domain || full) return;
    create.mutate(
      {
        scope: captureLinkScope(),
        links: [{ destination: url, domain, ...(title.trim() ? { title: title.trim() } : {}) }],
      },
      {
        onSuccess: ([link]) => {
          setCreated(link);
          void successHaptic();
        },
        onError: () => void errorHaptic(),
      },
    );
  }

  return (
    <BottomDrawer open title={created ? "Link ready" : "New link"} onDismiss={onDismiss}>
      {created ? (
        <View style={{ gap: spacing.medium }}>
          <ContentTitle selectable accessibilityLiveRegion="polite">
            {shortLinkLabel(created.short_url)}
          </ContentTitle>
          <BodyText numberOfLines={2}>{created.destination}</BodyText>
          <CopyLinkButton url={created.short_url} intent="focal" />
          <Button
            title="Share"
            icon="send"
            intent="ordinary"
            onPress={() => void shareLink(created.short_url)}
          />
          <Button title="Done" intent="quiet" onPress={onDismiss} />
        </View>
      ) : !domains.length ? (
        <BodyText>No link domain is ready. Set one up in Settings on the web.</BodyText>
      ) : (
        <View style={{ gap: spacing.medium }}>
          <View style={{ gap: spacing.extraSmall }}>
            <BodyText>Destination</BodyText>
            <TextField
              value={destination}
              onChangeText={setDestination}
              accessibilityLabel="Destination"
              placeholder="https://example.com/launch"
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              keyboardType="url"
              textContentType="URL"
              editable={!create.isPending}
            />
            {entered && !valid ? (
              <BodyText style={{ color: colors.error }}>Enter a public web address.</BodyText>
            ) : null}
          </View>
          <View style={{ gap: spacing.extraSmall }}>
            <BodyText>Name (optional)</BodyText>
            <TextField
              value={title}
              onChangeText={setTitle}
              accessibilityLabel="Name, optional"
              returnKeyType="done"
              onSubmitEditing={submit}
              editable={!create.isPending}
            />
          </View>
          {domains.length > 1 ? (
            <View style={{ gap: spacing.extraSmall }}>
              <BodyText>Domain</BodyText>
              <Segments
                values={domains.map((value) => ({ value, label: value }))}
                selected={domain}
                onSelect={setDomain}
              />
            </View>
          ) : null}
          {full ? <BodyText>You have used every new link in this month’s plan.</BodyText> : null}
          {create.error ? (
            <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
              {create.error.message}
            </BodyText>
          ) : null}
          <Button
            title="Create link"
            intent="focal"
            onPress={submit}
            loading={create.isPending}
            disabled={!valid || full}
          />
        </View>
      )}
    </BottomDrawer>
  );
}
