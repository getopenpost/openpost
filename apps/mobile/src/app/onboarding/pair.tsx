import { useNativeTheme } from "@/theme";
import * as WebBrowser from "expo-web-browser";
import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, BackHandler, StyleSheet, View } from "react-native";

import { PairingCode } from "@/components/onboarding/pairing-code";
import { OnboardingStep } from "@/components/onboarding/step";
import { StepError } from "@/components/onboarding/step-error";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText, Button } from "@/components/ui";
import { pollPairing, startPairing } from "@/lib/auth";
import { getToken, subscribeToken } from "@/lib/api/token-store";
import { successHaptic } from "@/lib/haptics";
import { isAbortError, pairingAttemptAction, waitForPairingResult } from "@/lib/pairing-loop";

type Phase = "starting" | "waiting" | "approved" | "denied" | "expired" | "error";

const PHASES: Record<Phase, { detail?: string; title: string }> = {
  starting: { title: "Pair this device", detail: "Getting your code." },
  waiting: { title: "Pair this device" },
  approved: { title: "Device paired", detail: "Opening your workspace." },
  denied: { title: "Pairing denied", detail: "This device was not approved in the browser." },
  expired: { title: "Code expired", detail: "Codes work for a few minutes." },
  error: { title: "Could not pair" },
};

export default function PairScreen() {
  const { colors } = useNativeTheme().manifest;
  const token = useSyncExternalStore(subscribeToken, getToken);
  const [phase, setPhase] = useState<Phase>("starting");
  const [userCode, setUserCode] = useState("");
  const [verificationUrl, setVerificationUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const attemptRef = useRef(attempt);

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        returnToLogin();
        return true;
      });
      return () => subscription.remove();
    }, []),
  );

  useFocusEffect(
    useCallback(() => {
      if (pairingAttemptAction(token) === "redirect") {
        router.replace("/");
        return;
      }

      const controller = new AbortController();
      const attemptId = attempt;
      const isCancelled = () => controller.signal.aborted || attemptRef.current !== attemptId;
      let navigationTimer: ReturnType<typeof setTimeout> | undefined;
      void (async () => {
        try {
          const state = await startPairing("OpenPost Mobile", controller.signal);
          if (isCancelled()) return;
          setUserCode(state.userCode);
          setVerificationUrl(state.verificationUrl);
          setPhase("waiting");
          const result = await waitForPairingResult({
            deviceCode: state.deviceCode,
            isCancelled,
            poll: (deviceCode) => pollPairing(deviceCode, controller.signal),
          });
          if (!result || isCancelled()) return;
          if (result.status === "approved") {
            void successHaptic();
            setPhase("approved");
            navigationTimer = setTimeout(() => router.replace("/"), 500);
          } else {
            setPhase(result.status);
          }
        } catch (err) {
          if (!isCancelled()) {
            setPhase("error");
            setError(
              isAbortError(err)
                ? "Your sign-in session changed. Get a new pairing code."
                : err instanceof Error
                  ? err.message
                  : "Could not start pairing",
            );
          }
        }
      })();
      return () => {
        controller.abort();
        if (navigationTimer) clearTimeout(navigationTimer);
      };
    }, [attempt, token]),
  );

  function restart() {
    setError(null);
    setPhase("starting");
    setUserCode("");
    setVerificationUrl("");
    setAttempt((current) => {
      const next = current + 1;
      attemptRef.current = next;
      return next;
    });
  }

  const waiting = phase === "starting" || phase === "waiting";
  const { detail, title } = PHASES[phase];
  const page = verificationUrl.replace(/^https?:\/\//, "").replace(/\?.*$/, "");

  return (
    <OnboardingStep
      title={title}
      detail={
        phase === "error" ? undefined : waiting && page ? `Enter this code at ${page}.` : detail
      }
      footer={
        phase === "approved" ? null : (
          <Button title="Back to sign in" intent="quiet" onPress={returnToLogin} />
        )
      }
    >
      <Stack.Screen options={{ headerShown: false }} />
      {waiting ? (
        <>
          <PairingCode code={userCode} />
          <Button
            title="Open verification page"
            intent="focal"
            disabled={!verificationUrl}
            onPress={() => void WebBrowser.openBrowserAsync(verificationUrl)}
          />
          <View
            accessibilityLiveRegion="polite"
            style={[styles.waiting, { opacity: phase === "waiting" ? 1 : 0 }]}
          >
            <ActivityIndicator color={colors.onSurfaceVariant} />
            <BodyText>Waiting for approval</BodyText>
          </View>
        </>
      ) : phase === "approved" ? (
        <View accessibilityRole="alert" accessibilityLabel="This device is paired">
          <ThemeIcon role="check" size={56} tintColor={colors.status.published} />
        </View>
      ) : (
        <>
          <StepError message={error} />
          <Button title="Get a new code" intent="focal" onPress={restart} />
        </>
      )}
    </OnboardingStep>
  );
}

function returnToLogin() {
  router.replace("/onboarding/login");
}

const styles = StyleSheet.create({
  waiting: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
    justifyContent: "center",
    marginTop: 8,
  },
});
