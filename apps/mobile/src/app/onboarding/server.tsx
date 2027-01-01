import { FormScrollView } from "@/components/form-scroll-view";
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
  TextField,
  useColors,
} from "@/components/ui";
import { Brand } from "@/components/brand";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { createServerChoice, serverChoiceErrorMessage } from "@/lib/server-choice";
import { ProxyHeadersEditor } from "@/components/proxy-headers-editor";
import { validateServerHeaders, type ServerHeader } from "@/lib/server-headers";
import { HOSTED_URL, probeServer, setServer } from "@/lib/server";

type Kind = "hosted" | "custom";
/** Keeps an error line and the Connect button above the keyboard, not only the address field. */
const CONNECT_SPACE = 136;

export default function ServerScreen() {
  const colors = useColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ from?: string }>();
  const [headers, setHeaders] = useState<ServerHeader[]>([]);
  const [url, setUrl] = useState("");
  const [showSelfHosted, setShowSelfHosted] = useState(false);
  const [busy, setBusy] = useState<Kind | null>(null);
  const [error, setError] = useState<{ kind: Kind; message: string } | null>(null);
  const [serverChoice] = useState(() =>
    createServerChoice({ probe: probeServer, persist: setServer }),
  );

  async function choose(target: string, kind: Kind) {
    let selectedHeaders: ServerHeader[];
    try {
      selectedHeaders = kind === "custom" ? validateServerHeaders(headers) : [];
    } catch (cause) {
      setError({
        kind,
        message: cause instanceof Error ? cause.message : "Check the proxy headers.",
      });
      return;
    }
    const operation = serverChoice.start(target, selectedHeaders);
    if (!operation) return;
    setBusy(kind);
    setError(null);
    try {
      const result = await operation;
      if (result.status === "failed") {
        setError({ kind, message: result.message });
        void errorHaptic();
        return;
      }
      void successHaptic();
      router.replace(params.from === "settings" ? "/" : "/onboarding/login");
    } catch (cause) {
      setError({ kind, message: serverChoiceErrorMessage(cause) });
      void errorHaptic();
    } finally {
      setBusy(null);
    }
  }

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false }} />
      <FormScrollView bottomOffset={CONNECT_SPACE} contentContainerStyle={styles.content}>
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

        {error?.kind === "hosted" ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {error.message}
          </BodyText>
        ) : null}

        <Button
          title={showSelfHosted ? "Hide self-hosted setup" : "Connect a self-hosted server"}
          intent="quiet"
          accessibilityHint={`${showSelfHosted ? "Hides" : "Shows"} the self-hosted server address field`}
          accessibilityState={{ expanded: showSelfHosted }}
          disabled={busy !== null}
          onPress={() => {
            setShowSelfHosted((current) => !current);
            setError(null);
          }}
        />

        {showSelfHosted ? (
          <>
            <TextField
              value={url}
              onChangeText={(value) => {
                setUrl(value);
                setError(null);
              }}
              accessibilityLabel="Self-hosted server address"
              placeholder="https://openpost.example.com"
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              editable={busy === null}
              keyboardType="url"
              returnKeyType="go"
              submitBehavior="submit"
              onSubmitEditing={() => {
                if (url.trim()) void choose(url, "custom");
              }}
            />
            {error?.kind === "custom" ? (
              <BodyText
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                style={{ color: colors.error }}
              >
                {error.message}
              </BodyText>
            ) : null}
            <Button
              title="Connect to server"
              intent="ordinary"
              disabled={busy !== null || url.trim().length === 0}
              loading={busy === "custom"}
              onPress={() => void choose(url, "custom")}
            />
            <ProxyHeadersEditor headers={headers} onChange={setHeaders} disabled={busy !== null} />
          </>
        ) : null}
      </FormScrollView>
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
});
