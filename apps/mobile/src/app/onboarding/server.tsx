import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";

import { OnboardingStep } from "@/components/onboarding/step";
import { StepError } from "@/components/onboarding/step-error";
import { Button, TextField } from "@/components/ui";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { createServerChoice, serverChoiceErrorMessage } from "@/lib/server-choice";
import { ProxyHeadersEditor } from "@/components/proxy-headers-editor";
import { validateServerHeaders, type ServerHeader } from "@/lib/server-headers";
import { HOSTED_URL, probeServer, setServer } from "@/lib/server";

type Kind = "hosted" | "custom";

export default function ServerScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ from?: string }>();
  const [headers, setHeaders] = useState<ServerHeader[]>([]);
  const [url, setUrl] = useState("");
  const [step, setStep] = useState<Kind>("hosted");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverChoice] = useState(() =>
    createServerChoice({ probe: probeServer, persist: setServer }),
  );

  async function choose(target: string, kind: Kind) {
    let selectedHeaders: ServerHeader[];
    try {
      selectedHeaders = kind === "custom" ? validateServerHeaders(headers) : [];
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Check the proxy headers.");
      return;
    }
    const operation = serverChoice.start(target, selectedHeaders);
    if (!operation) return;
    setBusy(true);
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
      setBusy(false);
    }
  }

  function show(next: Kind) {
    setStep(next);
    setError(null);
  }

  if (step === "hosted") {
    return (
      <OnboardingStep
        title="Sign in to OpenPost"
        detail={`Your account at ${HOSTED_URL.replace("https://", "")}.`}
        footer={
          <Button
            title="Connect a self-hosted server"
            intent="quiet"
            disabled={busy}
            onPress={() => show("custom")}
          />
        }
      >
        <Stack.Screen options={{ headerShown: false }} />
        <StepError message={error} />
        <Button
          title="Continue"
          intent="focal"
          loading={busy}
          onPress={() => void choose(HOSTED_URL, "hosted")}
        />
      </OnboardingStep>
    );
  }

  return (
    <OnboardingStep
      title="Connect your server"
      detail="The address you open OpenPost at."
      footer={
        <Button
          title="Use OpenPost Hosted instead"
          intent="quiet"
          disabled={busy}
          onPress={() => show("hosted")}
        />
      }
    >
      <Stack.Screen options={{ headerShown: false }} />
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
        editable={!busy}
        keyboardType="url"
        returnKeyType="go"
        submitBehavior="submit"
        onSubmitEditing={() => {
          if (url.trim()) void choose(url, "custom");
        }}
      />
      <StepError message={error} />
      <Button
        title="Connect to server"
        intent="focal"
        disabled={url.trim().length === 0}
        loading={busy}
        onPress={() => void choose(url, "custom")}
      />
      <ProxyHeadersEditor headers={headers} onChange={setHeaders} disabled={busy} />
    </OnboardingStep>
  );
}
