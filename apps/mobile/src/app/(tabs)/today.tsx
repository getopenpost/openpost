import { ScrollView } from "react-native";

import { PageHeader } from "@/components/page-header";
import { useTabBarSpace } from "@/components/tabs/tab-shell";
import { Screen } from "@/components/ui";
import { useNativeTheme } from "@/theme";

export default function TodayScreen() {
  const { spacing } = useNativeTheme().manifest;
  const now = new Date();
  const barSpace = useTabBarSpace();
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ paddingBottom: spacing.large + barSpace }}>
        <PageHeader
          title={now.toLocaleDateString(undefined, { weekday: "long" })}
          detail={now.toLocaleDateString(undefined, { day: "numeric", month: "long" })}
        />
      </ScrollView>
    </Screen>
  );
}
