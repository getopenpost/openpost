import { ScrollView, View } from "react-native";

import { AccountAvatar } from "@/components/account-avatar";
import { NativeText } from "@/components/native-text";
import { PlatformIcon, platformIconSupportsBadge } from "@/components/platform-icon";
import { PressableSurface } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { accountHandle, platformKey, platformLabel } from "@/lib/format";
import type { MobileAccount } from "@/lib/queries";
import { useNativeTheme } from "@/theme";

const CHIP = 40;

export type NetworkChip = {
  id: string;
  platform: string;
  account?: MobileAccount;
  /** Something here has to be fixed before the post can go out. */
  needsWork: boolean;
};

/** Everyone's words first, then one mark per account for what it says differently. */
export function NetworkChips({
  chips,
  onAdd,
  onSelect,
  selected,
}: {
  chips: readonly NetworkChip[];
  onAdd: () => void;
  /** Null is the text every account shares. */
  onSelect: (accountId: string | null) => void;
  selected: string | null;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const networks = chips.map((chip) => platformKey(chip.platform));
  return (
    <ScrollView
      horizontal
      accessibilityRole="tablist"
      keyboardShouldPersistTaps="always"
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: 6, paddingHorizontal: spacing.large, paddingVertical: 4 }}
      style={{ flexGrow: 0 }}
    >
      <Chip label="All accounts" selected={selected === null} onPress={() => onSelect(null)}>
        <NativeText
          maxFontSizeMultiplier={1.3}
          style={[
            typography.labelLarge,
            { color: selected === null ? colors.background : colors.onSurfaceVariant },
          ]}
        >
          All
        </NativeText>
      </Chip>
      {chips.map(({ account, id, needsWork, platform }) => {
        const active = selected === id;
        const name = accountHandle(
          account?.account_username,
          platformLabel(platform),
          platform,
          account?.alias,
        );
        const repeated =
          networks.filter((network) => network === platformKey(platform)).length > 1 ||
          !platformIconSupportsBadge(platform);
        return (
          <Chip
            key={id}
            label={[platformLabel(platform), name, needsWork ? "needs attention" : ""]
              .filter(Boolean)
              .join(", ")}
            selected={active}
            onPress={() => onSelect(id)}
          >
            {repeated ? (
              <AccountAvatar
                name={name}
                platform={platform}
                avatarUrl={account?.account_avatar_url}
                size={active ? CHIP - 8 : CHIP - 4}
              />
            ) : (
              <PlatformIcon
                platform={platform}
                size={20}
                color={active ? colors.background : colors.onSurfaceVariant}
              />
            )}
            {needsWork ? (
              <View
                style={{
                  backgroundColor: colors.error,
                  borderColor: colors.background,
                  borderRadius: 6,
                  borderWidth: 2,
                  end: -1,
                  height: 12,
                  position: "absolute",
                  top: -1,
                  width: 12,
                }}
              />
            ) : null}
          </Chip>
        );
      })}
      <Chip label="Choose accounts" role="button" onPress={onAdd}>
        <ThemeIcon role="add" size={20} tintColor={colors.onSurfaceVariant} />
      </Chip>
    </ScrollView>
  );
}

function Chip({
  children,
  label,
  onPress,
  role = "tab",
  selected = false,
}: {
  children: React.ReactNode;
  label: string;
  onPress: () => void;
  role?: "tab" | "button";
  selected?: boolean;
}) {
  const { colors, shape } = useNativeTheme().manifest;
  return (
    <PressableSurface
      accessibilityLabel={label}
      accessibilityRole={role}
      accessibilityState={role === "tab" ? { selected } : undefined}
      haptic="selection"
      hitSlop={{ bottom: 6, left: 3, right: 3, top: 6 }}
      onPress={onPress}
      pressedColor={selected ? colors.onSurface : undefined}
      style={{
        alignItems: "center",
        backgroundColor: selected ? colors.onSurface : colors.surface,
        borderRadius: shape.full,
        height: CHIP,
        minHeight: CHIP,
        width: CHIP,
      }}
    >
      {children}
    </PressableSurface>
  );
}
