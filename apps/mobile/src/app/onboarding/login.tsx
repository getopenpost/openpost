import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, type TextInput } from "react-native";

import {
  BodyText,
  Button,
  ContentSection,
  PageTitle,
  Screen,
  TextField,
  useColors,
} from "@/components/ui";
import { Brand } from "@/components/brand";
import { login, verifyTotp } from "@/lib/auth";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { clearServer, getServer, subscribeServer } from "@/lib/server";

/** Keeps an error line and Continue above the keyboard, not only the focused field. */
const CONTINUE_SPACE = 120;

export default function LoginScreen() {
  const colors = useColors();
  const server = useSyncExternalStore(subscribeServer, getServer);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordField = useRef<TextInput>(null);
  const requestController = useRef<AbortController | null>(null);

  useFocusEffect(
    useCallback(() => {
      setBusy(false);
      return () => {
        requestController.current?.abort();
        requestController.current = null;
      };
    }, []),
  );

  async function submit() {
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    setBusy(true);
    setError(null);
    try {
      if (mfaToken) {
        await verifyTotp(mfaToken, totpCode, controller.signal);
      } else {
        const result = await login(email.trim(), password, controller.signal);
        if (result.kind === "mfa") {
          setMfaToken(result.mfaToken);
          return;
        }
        if (result.kind === "email-verification") {
          setError("Verify your email address on the web first, then sign in again.");
          return;
        }
      }
      void successHaptic();
      router.replace("/");
    } catch (err) {
      if (controller.signal.aborted) return;
      void errorHaptic();
      setError(err instanceof Error ? err.message : "Sign in failed");
    } finally {
      if (requestController.current === controller) {
        requestController.current = null;
        setBusy(false);
      }
    }
  }

  async function chooseAnotherServer() {
    requestController.current?.abort();
    setError(null);
    try {
      await clearServer();
      router.replace("/onboarding/server");
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      setError("Could not change the server. Try again.");
    }
  }

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false }} />
      <KeyboardAwareScrollView
        bottomOffset={CONTINUE_SPACE}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
      >
        <Brand compact style={styles.brand} />
        <PageTitle>Sign in</PageTitle>
        <BodyText style={styles.subtitle}>
          {mfaToken
            ? "Enter the 6-digit code from your authenticator app."
            : server && !server.isHosted
              ? `Use your account on ${new URL(server.baseUrl).host}.`
              : "Use your OpenPost account."}
        </BodyText>

        {mfaToken ? (
          <TextField
            value={totpCode}
            onChangeText={setTotpCode}
            accessibilityLabel="Authenticator code"
            placeholder="123456"
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            maxLength={6}
            autoFocus
            onSubmitEditing={() => void submit()}
          />
        ) : (
          <>
            <TextField
              value={email}
              onChangeText={setEmail}
              accessibilityLabel="Email"
              placeholder="Email"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
              autoComplete="email"
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => passwordField.current?.focus()}
            />
            <TextField
              ref={passwordField}
              value={password}
              onChangeText={setPassword}
              accessibilityLabel="Password"
              placeholder="Password"
              secureTextEntry
              textContentType="password"
              autoComplete="password"
              returnKeyType="go"
              onSubmitEditing={() => {
                if (email && password && !busy) void submit();
              }}
            />
          </>
        )}

        {error ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {error}
          </BodyText>
        ) : null}

        <Button
          title="Continue"
          intent="focal"
          onPress={() => void submit()}
          disabled={busy || (mfaToken ? totpCode.length !== 6 : !email || !password)}
          loading={busy}
          style={styles.continue}
        />

        <ContentSection style={styles.pairCard}>
          <BodyText>Using single sign-on? Pair this device with a browser instead.</BodyText>
          <Button
            title="Pair with browser"
            intent="ordinary"
            onPress={() => router.push("/onboarding/pair")}
            disabled={busy}
            style={{ marginTop: 10 }}
          />
        </ContentSection>

        {server && !server.isHosted ? (
          <Button
            title="Edit proxy headers"
            intent="quiet"
            disabled={busy}
            onPress={() => router.push("/proxy-headers")}
          />
        ) : null}
        <Button
          title="Use a different server"
          intent="quiet"
          onPress={() => void chooseAnotherServer()}
          disabled={busy}
        />
      </KeyboardAwareScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: 20,
    paddingTop: 40,
    paddingBottom: 40,
    gap: 12,
  },
  brand: {
    marginBottom: 28,
  },
  subtitle: {
    marginBottom: 12,
  },
  continue: {
    marginTop: 4,
  },
  pairCard: {
    marginTop: 24,
  },
});
