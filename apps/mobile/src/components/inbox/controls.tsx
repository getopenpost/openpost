import { useEffect, useState } from "react";
import { View } from "react-native";
import { BottomDrawer } from "@/components/bottom-drawer";
import { Button, TextField } from "@/components/ui";
import { RadioRow, RowGroup } from "@/components/pressable-row";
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

export type InboxStatus = "all" | "unread" | "follow-up" | "archived";

const STATUSES: readonly { value: InboxStatus; label: string }[] = [
  { value: "all", label: "Everything" },
  { value: "unread", label: "Unread" },
  { value: "follow-up", label: "Follow-up" },
  { value: "archived", label: "Archived" },
];

/** What the list is narrowed to, in the words of the filter itself. */
export function filterLabel({
  account,
  kind,
  status,
}: {
  account?: MobileAccount;
  kind: ActivityKind;
  status: InboxStatus;
}): string {
  return [
    status !== "all" && STATUSES.find(({ value }) => value === status)?.label,
    kind && ACTIVITY_KINDS.find(({ value }) => value === kind)?.label,
    account && accountLabel(account),
  ]
    .filter(Boolean)
    .join(", ");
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
  onDismiss,
  onKind,
  onStatus,
  status,
}: {
  accounts: readonly MobileAccount[];
  accountId: string;
  onAccount: (id: string) => void;
  /** Leave out where there is only one kind of item. */
  kind?: ActivityKind;
  onDismiss: () => void;
  onKind: (kind: ActivityKind) => void;
  onStatus: (status: InboxStatus) => void;
  status: InboxStatus;
}) {
  const choices = accounts.map((account) => ({ value: account.id, label: accountLabel(account) }));
  return (
    <BottomDrawer compact open title="Filter" onDismiss={onDismiss}>
      <View style={{ gap: 24 }}>
        <Choices
          onDismiss={onDismiss}
          onSelect={onStatus}
          selected={status}
          title="Show"
          values={STATUSES}
        />
        {kind !== undefined ? (
          <Choices
            onDismiss={onDismiss}
            onSelect={onKind}
            selected={kind}
            title="Kind"
            values={ACTIVITY_KINDS}
          />
        ) : null}
        {choices.length || accountId ? (
          <Choices
            onDismiss={onDismiss}
            onSelect={onAccount}
            selected={accountId}
            title="Account"
            values={[{ value: "", label: "All accounts" }, ...choices]}
          />
        ) : null}
      </View>
    </BottomDrawer>
  );
}

function Choices<T extends string>({
  onDismiss,
  onSelect,
  selected,
  title,
  values,
}: {
  onDismiss: () => void;
  onSelect: (value: T) => void;
  selected: T;
  title: string;
  values: readonly { value: T; label: string }[];
}) {
  return (
    <RowGroup title={title} accessibilityLabel={title} accessibilityRole="radiogroup">
      {values.map(({ value, label }) => (
        <RadioRow
          key={value || "all"}
          title={label}
          selected={selected === value}
          onPress={() => {
            onDismiss();
            onSelect(value);
          }}
        />
      ))}
    </RowGroup>
  );
}
