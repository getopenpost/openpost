import { useState } from "react";
import { Pressable, View } from "react-native";
import { BottomDrawer } from "@/components/bottom-drawer";
import { Button } from "@/components/ui";
import { NativeText as Text } from "@/components/native-text";
import { useNativeTheme } from "@/theme";
import type { MobileAccount } from "@/lib/queries";
import { platformLabel } from "@/lib/format";

export function InboxStatusTabs<T extends string>({
  values,
  selected,
  onSelect,
}: {
  values: readonly { value: T; label: string }[];
  selected: T;
  onSelect: (value: T) => void;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        maxWidth: "100%",
        columnGap: spacing.small,
        rowGap: spacing.small,
      }}
    >
      {values.map(({ value, label }) => {
        const active = selected === value;
        return (
          <Pressable
            key={value}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onSelect(value)}
            style={({ pressed }) => ({
              alignItems: "center",
              justifyContent: "center",
              minHeight: 44,
              minWidth: 44,
              maxWidth: "100%",
              opacity: pressed ? 0.75 : 1,
              paddingHorizontal: 2,
            })}
          >
            <Text
              style={[
                typography.labelLarge,
                { color: active ? colors.onSurface : colors.onSurfaceVariant },
              ]}
            >
              {label}
            </Text>
            <View
              style={{
                alignSelf: "stretch",
                backgroundColor: active ? colors.primary : "transparent",
                borderRadius: 1,
                height: 2,
                marginTop: 3,
              }}
            />
          </Pressable>
        );
      })}
    </View>
  );
}

function accountLabel(account: MobileAccount) {
  const name = account.alias || account.account_username;
  const platform = platformLabel(account.platform);
  return name ? `${name} · ${platform}` : platform;
}

export function AccountFilter({
  accounts,
  value,
  onChange,
}: {
  accounts: readonly MobileAccount[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const { spacing } = useNativeTheme().manifest;
  const selected = accounts.find((account) => account.id === value);
  if (!accounts.length && !value) return null;
  function select(id: string) {
    setOpen(false);
    onChange(id);
  }
  return (
    <>
      <Button
        title={selected ? accountLabel(selected) : value ? "Selected account" : "All accounts"}
        icon="account"
        intent="ordinary"
        style={{ maxWidth: "100%", paddingHorizontal: spacing.small }}
        accessibilityHint="Filter Inbox by account"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
      />
      {open ? (
        <BottomDrawer open title="Filter by account" onDismiss={() => setOpen(false)}>
          <Button
            title="All accounts"
            intent={value ? "ordinary" : "primary"}
            accessibilityState={{ selected: !value }}
            onPress={() => select("")}
          />
          {accounts.map((account) => (
            <Button
              key={account.id}
              title={accountLabel(account)}
              intent={value === account.id ? "primary" : "ordinary"}
              accessibilityState={{ selected: value === account.id }}
              onPress={() => select(account.id)}
            />
          ))}
        </BottomDrawer>
      ) : null}
    </>
  );
}

export function InboxDivider() {
  const { colors } = useNativeTheme().manifest;
  return <View style={{ height: 1, backgroundColor: colors.outlineVariant }} />;
}
