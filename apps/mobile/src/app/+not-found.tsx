import { router, Stack } from "expo-router";

import { OnboardingStep } from "@/components/onboarding/step";
import { Button } from "@/components/ui";

export default function NotFoundScreen() {
  return (
    <OnboardingStep title="Page not found" detail="The link may be old or mistyped.">
      <Stack.Screen options={{ headerShown: false }} />
      <Button title="Go to Today" intent="focal" onPress={() => router.replace("/")} />
    </OnboardingStep>
  );
}
