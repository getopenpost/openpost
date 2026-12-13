import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { AccountAvatar } from "@/components/account-avatar";
import { BottomDrawer } from "@/components/bottom-drawer";
import { CopyLinkButton } from "@/components/copy-link-button";
import { linksUnsupported } from "@/components/link-report";
import { NativeText as Text } from "@/components/native-text";
import { DelayedQueryPlaceholder, QueryNotice } from "@/components/query-state";
import { Segments } from "@/components/segments";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText, Button } from "@/components/ui";
import { workspaceScopeIsCurrent } from "@/lib/composer/scope";
import type { ComposerDraft } from "@/lib/composer/use-composer-draft";
import { accountHandle, platformKey, platformLabel } from "@/lib/format";
import { errorHaptic, selectionHaptic, successHaptic } from "@/lib/haptics";
import { useLinkLibrary, type MobileAccount } from "@/lib/queries";
import {
  anchoredLinksForSource,
  linkDomains,
  linkSources,
  linkRanges,
  linksRemaining,
  managedLinkHosts,
  shortLinkLabel,
  trackableLinks,
  type AnchoredLink,
  type LinkRow,
} from "@/lib/tracked-links";
import { captureLinkScope, useCreateLinks } from "@/lib/use-create-links";
import { useNativeTheme } from "@/theme";

// Captions on these networks show a URL as plain text, so nobody can tap it.
const PLAIN_TEXT_CAPTIONS = new Set(["instagram", "tiktok"]);
const MAX_BATCH = 100;

type Props = {
  draft: ComposerDraft;
  accounts: readonly MobileAccount[];
  accountIds: readonly string[];
  disabled: boolean;
  onChooseAccounts: () => void;
};

/** Offers click tracking once the post contains a link. Nothing is created until asked. */
export function ComposerLinks(props: Props) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const { draft, accountIds, disabled, onChooseAccounts } = props;
  const [open, setOpen] = useState(false);
  const rows = trackableLinks(draft, accountIds);
  const hasLinks =
    rows.length > 0 ||
    linkSources(draft.snapshot).some(
      (source, index) =>
        linkRanges(
          draft.canonicalTextEdits[source.key]?.body ?? (index === 0 ? draft.body : source.body),
        ).length > 0,
    );
  if (!hasLinks) return null;
  const tracked = rows.filter((row) => row.accounts.some(({ link }) => link)).length;
  const summary = !accountIds.length
    ? "Choose accounts first"
    : tracked
      ? `${tracked} of ${rows.length} tracked`
      : "Count clicks with short links";
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Link clicks. ${summary}`}
        disabled={disabled}
        onPress={() => (accountIds.length ? setOpen(true) : onChooseAccounts())}
        style={({ pressed }) => [
          styles.entry,
          {
            borderBottomColor: colors.outlineVariant,
            paddingVertical: spacing.medium,
            opacity: pressed || disabled ? 0.65 : 1,
          },
        ]}
      >
        <View style={styles.entryIcon}>
          <ThemeIcon role="link" size={22} tintColor={colors.primary} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[typography.titleMedium, { color: colors.onSurface }]}>Link clicks</Text>
          <BodyText numberOfLines={1}>{summary}</BodyText>
        </View>
        <ThemeIcon role="disclosure" size={20} tintColor={colors.onSurfaceVariant} />
      </Pressable>
      {open ? <TrackLinksDrawer {...props} onDismiss={() => setOpen(false)} /> : null}
    </>
  );
}

function TrackLinksDrawer({
  draft,
  accounts,
  accountIds,
  disabled,
  onDismiss,
}: Props & { onDismiss: () => void }) {
  const { colors, spacing } = useNativeTheme().manifest;
  const library = useLinkLibrary();
  const create = useCreateLinks();
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [chosenDomain, setChosenDomain] = useState("");
  const domains = linkDomains(library.data);
  const domain = domains.includes(chosenDomain) ? chosenDomain : (domains[0] ?? "");
  const rows = trackableLinks(draft, accountIds, managedLinkHosts(library.data));
  const platformOf = (id: string) => accounts.find((account) => account.id === id)?.platform ?? "";
  const choiceKey = (row: LinkRow, accountId: string) => `${row.key}:${accountId}`;
  const isPicked = (row: LinkRow, accountId: string) =>
    choices[choiceKey(row, accountId)] ??
    (row.eligibility === "ready" && !PLAIN_TEXT_CAPTIONS.has(platformKey(platformOf(accountId))));
  const picked = rows.flatMap((row) =>
    row.eligibility === "managed" || row.eligibility === "blocked"
      ? []
      : row.accounts
          .filter(({ accountId, link }) => !link && isPicked(row, accountId))
          .map((account) => ({ ...account, url: row.url, sourceKey: row.sourceKey })),
  );
  const remaining = linksRemaining(library.data);
  const overLimit = remaining !== undefined && picked.length > remaining;
  const locked = disabled || create.isPending;

  function update(sourceKey: string, change: (links: readonly AnchoredLink[]) => AnchoredLink[]) {
    const index = linkSources(draft.snapshot).findIndex(({ key }) => key === sourceKey);
    draft.markEditorDirty();
    draft.setTrackedLinks((current) => ({
      ...current,
      [sourceKey]: change(
        anchoredLinksForSource({ ...draft, trackedLinks: current }, sourceKey, index),
      ),
    }));
  }

  function track() {
    if (locked || !picked.length || !domain) return;
    const scope = captureLinkScope();
    create.mutate(
      {
        scope,
        links: picked.map(({ url }) => ({ destination: url, domain, origin: "post" as const })),
      },
      {
        onSuccess: (links) => {
          if (!workspaceScopeIsCurrent(scope)) return;
          for (const sourceKey of new Set(picked.map((item) => item.sourceKey))) {
            const added = picked.flatMap((item, index): AnchoredLink[] =>
              item.sourceKey === sourceKey
                ? [
                    {
                      account_id: item.accountId,
                      link_id: links[index].id,
                      url: item.url,
                      short_url: links[index].short_url,
                      start: item.start,
                      end: item.end,
                      body: item.body,
                    },
                  ]
                : [],
            );
            update(sourceKey, (current) => [...current, ...added]);
          }
          void successHaptic();
        },
        onError: () => void errorHaptic(),
      },
    );
  }

  return (
    <BottomDrawer open title="Link clicks" onDismiss={onDismiss}>
      {!library.data ? (
        library.isError ? (
          linksUnsupported(library.error) ? (
            <BodyText>Update OpenPost on this server to track clicks.</BodyText>
          ) : (
            <QueryNotice message="Could not load links." retry={() => void library.refetch()} />
          )
        ) : (
          <DelayedQueryPlaceholder pending offline={library.fetchStatus === "paused"} />
        )
      ) : null}
      {rows.map((row) => (
        <View key={row.key} style={{ gap: spacing.extraSmall }}>
          <BodyText numberOfLines={2} style={{ color: colors.onSurface }}>
            {shortLinkLabel(row.url)}
          </BodyText>
          {row.eligibility === "managed" ? (
            <BodyText>Already a short link</BodyText>
          ) : row.eligibility === "blocked" ? (
            <BodyText>Only public web addresses can be tracked</BodyText>
          ) : row.eligibility === "quiet" ? (
            <BodyText>This link may be private or already shortened</BodyText>
          ) : null}
          {row.accounts.map(({ accountId, link }) => {
            const account = accounts.find(({ id }) => id === accountId);
            const platform = platformLabel(account?.platform ?? "");
            const name = accountHandle(
              account?.account_username,
              platform,
              account?.platform,
              account?.alias,
            );
            const plain = PLAIN_TEXT_CAPTIONS.has(platformKey(account?.platform ?? ""));
            if (!link && (row.eligibility === "managed" || row.eligibility === "blocked"))
              return null;
            const picker = !link;
            const checked = picker && isPicked(row, accountId);
            return (
              <View key={accountId}>
                <Pressable
                  accessibilityRole={picker ? "checkbox" : "text"}
                  accessibilityLabel={
                    link ? `${name}, ${platform}, tracked` : `Track for ${name}, ${platform}`
                  }
                  accessibilityState={picker ? { checked, disabled: locked } : undefined}
                  disabled={!picker || locked}
                  onPress={() => {
                    void selectionHaptic();
                    setChoices((current) => ({
                      ...current,
                      [choiceKey(row, accountId)]: !checked,
                    }));
                  }}
                  style={({ pressed }) => [
                    styles.account,
                    { gap: spacing.medium, opacity: pressed ? 0.65 : 1 },
                  ]}
                >
                  <AccountAvatar
                    name={name}
                    platform={account?.platform ?? ""}
                    avatarUrl={account?.account_avatar_url}
                    size={32}
                  />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <BodyText numberOfLines={1} style={{ color: colors.onSurface }}>
                      {name}
                    </BodyText>
                    {link ? (
                      <BodyText numberOfLines={1}>{shortLinkLabel(link.short_url)}</BodyText>
                    ) : plain ? (
                      <BodyText>Links in {platform} captions can’t be tapped</BodyText>
                    ) : null}
                  </View>
                  {picker ? (
                    <View
                      style={[
                        styles.checkbox,
                        {
                          borderColor: checked ? colors.primary : colors.onSurfaceVariant,
                          backgroundColor: checked ? colors.primary : "transparent",
                        },
                      ]}
                    >
                      {checked ? (
                        <ThemeIcon role="check" size={15} tintColor={colors.onPrimary} />
                      ) : null}
                    </View>
                  ) : null}
                </Pressable>
                {link ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.small }}>
                    <CopyLinkButton url={link.short_url} />
                    <Button
                      title="Use original link"
                      intent="quiet"
                      disabled={locked}
                      onPress={() =>
                        update(row.sourceKey, (current) =>
                          current.filter(
                            (item) =>
                              item.account_id !== accountId || item.link_id !== link.link_id,
                          ),
                        )
                      }
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ))}
      {domains.length > 1 ? (
        <Segments
          values={domains.map((value) => ({ value, label: value }))}
          selected={domain}
          onSelect={setChosenDomain}
        />
      ) : null}
      {library.data && !domains.length ? (
        <BodyText>No link domain is ready. Set one up in Settings on the web.</BodyText>
      ) : null}
      {overLimit ? (
        <BodyText accessibilityLiveRegion="polite">
          {remaining
            ? `Your plan has ${remaining} new ${remaining === 1 ? "link" : "links"} left this month.`
            : "You have used every new link in this month’s plan."}
        </BodyText>
      ) : null}
      {picked.length > MAX_BATCH ? (
        <BodyText>Choose {MAX_BATCH} links or fewer at a time.</BodyText>
      ) : null}
      {create.error ? (
        <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
          {create.error.message}
        </BodyText>
      ) : null}
      {domain && picked.length ? (
        <>
          <BodyText>Your text keeps the original. The published post uses {domain}.</BodyText>
          <Button
            title={picked.length === 1 ? "Track 1 link" : `Track ${picked.length} links`}
            onPress={track}
            loading={create.isPending}
            disabled={locked || overLimit || picked.length > MAX_BATCH}
          />
        </>
      ) : (
        <Button title="Done" intent="ordinary" onPress={onDismiss} />
      )}
    </BottomDrawer>
  );
}

const styles = StyleSheet.create({
  entry: {
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 12,
    minHeight: 68,
  },
  entryIcon: { alignItems: "center", height: 42, justifyContent: "center", width: 42 },
  account: { alignItems: "center", flexDirection: "row", minHeight: 48 },
  checkbox: {
    alignItems: "center",
    borderRadius: 6,
    borderWidth: 1.5,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
});
