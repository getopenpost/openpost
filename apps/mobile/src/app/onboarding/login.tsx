import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { View, type TextInput } from "react-native";

import { OnboardingStep } from "@/components/onboarding/step";
import { StepError } from "@/components/onboarding/step-error";
import { Button, TextField } from "@/components/ui";
import { login, verifyTotp } from "@/lib/auth";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { clearServer, getServer, subscribeServer } from "@/lib/server";

export default function LoginScreen() {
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

  const ready = mfaToken ? totpCode.length === 6 : Boolean(email && password);
  const host = server && !server.isHosted ? new URL(server.baseUrl).host : "";

  return (
    <OnboardingStep
      title={mfaToken ? "Enter your code" : "Sign in"}
      detail={
        mfaToken
          ? "The 6 digits in your authenticator app."
          : host
            ? `Your account on ${host}.`
            : "Your OpenPost account."
      }
      footer={
        <View>
          {host ? (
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
        </View>
      }
    >
      <Stack.Screen options={{ headerShown: false }} />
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
              if (ready && !busy) void submit();
            }}
          />
        </>
      )}
      <StepError message={error} />
      <Button
        title="Continue"
        intent="focal"
        onPress={() => void submit()}
        disabled={!ready}
        loading={busy}
      />
      {mfaToken ? (
        <Button
          title="Back to password"
          intent="quiet"
          disabled={busy}
          onPress={() => {
            setMfaToken(null);
            setTotpCode("");
            setError(null);
          }}
        />
      ) : (
        <Button
          title="Pair with browser"
          intent="ordinary"
          accessibilityHint="For single sign-on, or when you are signed in on the web"
          onPress={() => router.push("/onboarding/pair")}
          disabled={busy}
        />
      )}
    </OnboardingStep>
  );
}
