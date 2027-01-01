import { FormScrollView } from "@/components/form-scroll-view";
import { Stack, Redirect, useRouter } from "expo-router";
import { useState, useSyncExternalStore } from "react";
import { BodyText, Button, ContentTitle, Screen } from "@/components/ui";
import { ProxyHeadersEditor } from "@/components/proxy-headers-editor";
import { getServer, subscribeServer, updateServerHeaders } from "@/lib/server";
import { validateServerHeaders } from "@/lib/server-headers";
import { usePendingAction } from "@/lib/use-pending-action";
import { useLaunchSession } from "@/lib/launch-session";
import { useNativeTheme } from "@/theme";

export default function ProxyHeadersScreen() {
  const server = useSyncExternalStore(subscribeServer, getServer);
  const [editingServer] = useState(() => server?.baseUrl);
  const [headers, setHeaders] = useState(() => server?.headers ?? []);
  const { pending: busy, run } = usePendingAction();
  const [error, setError] = useState<string | null>(null);
  const { colors, spacing } = useNativeTheme().manifest;
  const router = useRouter();
  const launch = useLaunchSession();
  const changed = JSON.stringify(headers) !== JSON.stringify(server?.headers ?? []);
  if (!server || server.isHosted || server.baseUrl !== editingServer) return <Redirect href="/" />;

  async function save() {
    setError(null);
    try {
      await updateServerHeaders(validateServerHeaders(headers));
      if (getServer()?.baseUrl !== editingServer) return;
      launch.reload();
      router.replace("/");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save proxy headers. Try again.");
    }
  }

  return (
    <Screen safeTop={false}>
      <Stack.Screen
        options={{
          title: "Proxy headers",
          headerShown: true,
        }}
      />
      <FormScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          gap: spacing.large,
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.extraLarge,
        }}
      >
        <ContentTitle selectable numberOfLines={2}>
          {new URL(server.baseUrl).host}
        </ContentTitle>
        <ProxyHeadersEditor headers={headers} onChange={setHeaders} disabled={busy} expanded />
        {error ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {error}
          </BodyText>
        ) : null}
        <Button
          title="Save headers"
          intent="focal"
          disabled={!changed}
          onPress={() => void run(save)}
          loading={busy}
        />
      </FormScrollView>
    </Screen>
  );
}
