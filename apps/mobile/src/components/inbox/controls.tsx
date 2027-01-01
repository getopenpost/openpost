import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { BottomDrawer } from "@/components/bottom-drawer";
import { Button, TextField } from "@/components/ui";
import { RadioRow, RowGroup } from "@/components/pressable-row";
import { Segments } from "@/components/segments";
import { useNativeTheme } from "@/theme";
import type { MobileAccount } from "@/lib/queries";
import { platformLabel } from "@/lib/format";

export type ActivityKind = "" | "comment" | "mention" | "review";

const ACTIVITY_KINDS: readonly { value: ActivityKind; label: string }[] = [
  { value: "", label: "All activity" },
  { value: "comment", label: "Comments" },
  { value: "mention", label: "Mentions" },
  { value: "review", label: "Reviews" },
];

export function InboxStatusTabs<T extends string>(
  props: Omit<React.ComponentProps<typeof Segments<T>>, "variant">,
) {
  return <Segments {...props} variant="underline" />;
}

export function accountLabel(
  account: Pick<MobileAccount, "platform"> &
    Partial<Pick<MobileAccount, "alias" | "account_username">>,
) {
  const name = account.alias || account.account_username;
  const platform = platformLabel(account.platform);
  return name ? `${name} · ${platform}` : platform;
}

/** Keeps each keystroke to itself and reports the words after a short pause. */
export function InboxSearch({
  placeholder,
  onSearch,
  onClose,
}: {
  placeholder: string;
  onSearch: (query: string) => void;
  onClose: () => void;
}) {
  const { spacing } = useNativeTheme().manifest;
  const [text, setText] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => onSearch(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text, onSearch]);
  return (
    <View style={{ alignItems: "center", flexDirection: "row", gap: spacing.extraSmall }}>
      <TextField
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        value={text}
        onChangeText={setText}
        returnKeyType="search"
        clearButtonMode="while-editing"
        style={{ flex: 1 }}
      />
      <Button
        title="Cancel"
        intent="quiet"
        onPress={onClose}
        style={{ paddingHorizontal: spacing.small }}
      />
    </View>
  );
}

export function InboxFilter({
  accounts,
  accountId,
  onAccount,
  kind,
  onKind,
}: {
  accounts: readonly MobileAccount[];
  accountId: string;
  onAccount: (id: string) => void;
  /** Leave out where there is only one kind of item. */
  kind?: ActivityKind;
  onKind: (kind: ActivityKind) => void;
}) {
  const [open, setOpen] = useState(false);
  const { spacing } = useNativeTheme().manifest;
  const count = (accountId ? 1 : 0) + (kind ? 1 : 0);
  if (!accounts.length && !accountId && kind === undefined) return null;
  return (
    <>
      <Button
        title={count ? `Filter · ${count}` : "Filter"}
        accessibilityLabel={count ? `Filter, ${count} on` : "Filter"}
        intent="quiet"
        style={{ paddingHorizontal: spacing.small }}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
      />
      {open ? (
        <BottomDrawer compact open title="Filter" onDismiss={() => setOpen(false)}>
          {kind !== undefined ? (
            <RowGroup title="Show" accessibilityLabel="Show" accessibilityRole="radiogroup">
              {ACTIVITY_KINDS.map(({ value, label }) => (
                <RadioRow
                  key={label}
                  title={label}
                  selected={kind === value}
                  onPress={() => {
                    setOpen(false);
                    onKind(value);
                  }}
                />
              ))}
            </RowGroup>
          ) : null}
          <RowGroup title="Account" accessibilityLabel="Account" accessibilityRole="radiogroup">
            {[{ id: "", label: "All accounts" }]
              .concat(accounts.map((account) => ({ id: account.id, label: accountLabel(account) })))
              .map(({ id, label }) => (
                <RadioRow
                  key={id || "all"}
                  title={label}
                  selected={accountId === id}
                  onPress={() => {
                    setOpen(false);
                    onAccount(id);
                  }}
                />
              ))}
          </RowGroup>
        </BottomDrawer>
      ) : null}
    </>
  );
}

export function InboxDivider() {
  const { colors, spacing } = useNativeTheme().manifest;
  return (
    <View
      style={{
        backgroundColor: colors.outlineVariant,
        height: StyleSheet.hairlineWidth,
        marginHorizontal: spacing.large,
      }}
    />
  );
}
