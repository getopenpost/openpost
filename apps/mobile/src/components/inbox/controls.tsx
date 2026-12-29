import { useState } from "react";
import { View } from "react-native";
import { BottomDrawer } from "@/components/bottom-drawer";
import { Button } from "@/components/ui";
import { RadioRow, RowGroup } from "@/components/pressable-row";
import { Segments } from "@/components/segments";
import { useNativeTheme } from "@/theme";
import type { MobileAccount } from "@/lib/queries";
import { platformLabel } from "@/lib/format";

export function InboxStatusTabs<T extends string>(
  props: Omit<React.ComponentProps<typeof Segments<T>>, "variant">,
) {
  return <Segments {...props} variant="underline" />;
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
        <BottomDrawer compact open title="Filter by account" onDismiss={() => setOpen(false)}>
          <RowGroup accessibilityLabel="Account" accessibilityRole="radiogroup">
            <RadioRow title="All accounts" selected={!value} onPress={() => select("")} />
            {accounts.map((account) => (
              <RadioRow
                key={account.id}
                title={accountLabel(account)}
                selected={value === account.id}
                onPress={() => select(account.id)}
              />
            ))}
          </RowGroup>
        </BottomDrawer>
      ) : null}
    </>
  );
}

export function InboxDivider() {
  const { colors } = useNativeTheme().manifest;
  return <View style={{ height: 1, backgroundColor: colors.outlineVariant }} />;
}
