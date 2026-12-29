import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet } from "react-native";

import {
  BodyText,
  Button,
  ContentSection,
  ContentTitle,
  PageTitle,
  Screen,
  SectionHeader,
  TextField,
  useColors,
} from "@/components/ui";
import { Brand } from "@/components/brand";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { createServerChoice, serverChoiceErrorMessage } from "@/lib/server-choice";
import { ProxyHeadersEditor } from "@/components/proxy-headers-editor";
import { validateServerHeaders, type ServerHeader } from "@/lib/server-headers";
import { HOSTED_URL, probeServer, setServer } from "@/lib/server";

export default function ServerScreen() {
  const colors = useColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ from?: string }>();
  const [headers, setHeaders] = useState<ServerHeader[]>([]);
  const [url, setUrl] = useState("");
  const [showSelfHosted, setShowSelfHosted] = useState(false);
  const [busy, setBusy] = useState<"hosted" | "custom" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [serverChoice] = useState(() =>
    createServerChoice({ probe: probeServer, persist: setServer }),
  );

  async function choose(target: string, kind: "hosted" | "custom") {
    let selectedHeaders: ServerHeader[];
    try {
      selectedHeaders = kind === "custom" ? validateServerHeaders(headers) : [];
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Check the proxy headers.");
      return;
    }
    const operation = serverChoice.start(target, selectedHeaders);
    if (!operation) return;
    setBusy(kind);
    setError(null);
    try {
      const result = await operation;
      if (result.status === "failed") {
        setError(result.message);
        void errorHaptic();
        return;
      }
      void successHaptic();
      router.replace(params.from === "settings" ? "/" : "/onboarding/login");
    } catch (cause) {
      setError(serverChoiceErrorMessage(cause));
      void errorHaptic();
    } finally {
      setBusy(null);
    }
  }

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false }} />
      <KeyboardAwareScrollView
        bottomOffset={18}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
      >
        <Brand style={styles.brand} />
        <PageTitle>Sign in to OpenPost</PageTitle>
        <BodyText style={styles.subtitle}>Choose where to sign in.</BodyText>

        <ContentSection style={styles.hostedCard}>
          <ContentTitle>OpenPost Hosted</ContentTitle>
          <BodyText>Managed at {HOSTED_URL.replace("https://", "")}</BodyText>
          <Button
            title="Continue to sign in"
            intent="focal"
            disabled={busy !== null}
            loading={busy === "hosted"}
            onPress={() => void choose(HOSTED_URL, "hosted")}
            style={styles.hostedButton}
          />
        </ContentSection>

        {error ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {error}
          </BodyText>
        ) : null}

        <Button
          title={showSelfHosted ? "Hide self-hosted setup" : "Connect a self-hosted server"}
          intent="quiet"
          accessibilityHint={`${showSelfHosted ? "Hides" : "Shows"} the self-hosted server address field`}
          accessibilityState={{ expanded: showSelfHosted }}
          disabled={busy !== null}
          onPress={() => setShowSelfHosted((current) => !current)}
        />

        {showSelfHosted ? (
          <>
            <SectionHeader label="Your server" />
            <TextField
              value={url}
              onChangeText={setUrl}
              accessibilityLabel="Self-hosted server address"
              placeholder="openpost.example.com"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="done"
              onSubmitEditing={() => void choose(url, "custom")}
            />
            <BodyText>Use the HTTPS address for your OpenPost server.</BodyText>
            <ProxyHeadersEditor headers={headers} onChange={setHeaders} disabled={busy !== null} />
            <Button
              title="Connect to server"
              intent="ordinary"
              disabled={busy !== null || url.trim().length === 0}
              loading={busy === "custom"}
              onPress={() => void choose(url, "custom")}
              style={styles.connectButton}
            />
          </>
        ) : null}
      </KeyboardAwareScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: 20,
    paddingTop: 44,
    paddingBottom: 40,
    gap: 12,
  },
  brand: {
    marginBottom: 28,
  },
  subtitle: {
    marginBottom: 16,
  },
  hostedCard: {
    gap: 4,
  },
  hostedButton: {
    marginTop: 12,
  },
  connectButton: {
    marginTop: 4,
  },
});
