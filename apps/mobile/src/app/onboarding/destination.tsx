import * as WebBrowser from "expo-web-browser";
import { router, Stack } from "expo-router";
import { usePendingAction } from "@/lib/use-pending-action";
import { useEffect, useState } from "react";

import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { OnboardingStep } from "@/components/onboarding/step";
import { StepError } from "@/components/onboarding/step-error";
import { RoundButton } from "@/components/round-button";
import { BodyText, Button } from "@/components/ui";
import { destinationState } from "@/lib/first-use";
import { useAccounts, useWorkspaceId } from "@/lib/queries";
import { getServer } from "@/lib/server";

export default function DestinationScreen() {
  const workspaceId = useWorkspaceId();
  const server = getServer();
  const { pending, run } = usePendingAction();
  const [openFailed, setOpenFailed] = useState(false);
  const [checked, setChecked] = useState(false);
  const accounts = useAccounts(Boolean(workspaceId));
  const state = !server
    ? null
    : accounts.data
      ? destinationState(accounts.data, server.baseUrl)
      : destinationState(null);
  const readyRoute = state?.kind === "ready" ? state.route : null;

  useEffect(() => {
    if (!workspaceId) {
      router.replace("/onboarding/workspace");
      return;
    }
    if (!server) {
      router.replace("/onboarding/server");
      return;
    }
    if (readyRoute) router.replace(readyRoute);
  }, [readyRoute, server, workspaceId]);

  const hasData = accounts.data !== undefined;
  const showProgress = !hasData && accounts.isPending;

  const setup = hasData && state?.kind === "setup" ? state : null;

  async function openSettings(target: string) {
    setOpenFailed(false);
    try {
      const url = new URL(target);
      if (workspaceId) url.searchParams.set("workspace_id", workspaceId);
      await WebBrowser.openBrowserAsync(url.toString());
      // Closing the browser is the moment the account may be there.
      await accounts.refetch();
    } catch {
      setOpenFailed(true);
    }
  }

  return (
    <OnboardingStep
      corner={<RoundButton icon="menu" label="Menu" onPress={() => router.push("/menu")} />}
      title={setup?.title ?? "Accounts"}
      detail={setup?.body}
      footer={
        showProgress ? null : (
          <Button
            title={setup?.actions[2].label ?? "Back to workspaces"}
            intent="quiet"
            onPress={() =>
              router.replace({
                pathname: setup?.actions[2].route ?? "/onboarding/workspace",
                params: { from: "destination", mode: "switch" },
              })
            }
          />
        )
      }
    >
      <Stack.Screen options={{ headerShown: false }} />
      <DelayedQueryPlaceholder
        pending={showProgress}
        shape="list"
        offline={accounts.fetchStatus === "paused"}
      />
      {accounts.isError && !hasData ? (
        <InitialQueryError
          title="Could not check accounts"
          message={
            accounts.error instanceof Error ? accounts.error.message : "Could not load accounts"
          }
          retry={() => void accounts.refetch()}
        />
      ) : null}
      {accounts.isError && hasData ? (
        <QueryNotice
          message="Could not refresh accounts. Current destinations remain visible."
          retry={() => void accounts.refetch()}
        />
      ) : null}
      {hasData && accounts.fetchStatus === "paused" ? (
        <QueryNotice message="You are offline. Current accounts remain visible." offline />
      ) : null}
      {setup ? (
        <>
          <StepError message={openFailed ? "Could not open account settings. Try again." : null} />
          <Button
            title={setup.actions[0].label}
            intent="focal"
            accessibilityRole="link"
            loading={pending}
            onPress={() => void run(() => openSettings(setup.actions[0].url))}
          />
          <Button
            title={setup.actions[1].label}
            intent="ordinary"
            loading={accounts.isFetching}
            onPress={() => void accounts.refetch().then(() => setChecked(true))}
          />
          {checked && !accounts.isFetching && !accounts.isError ? (
            <BodyText accessibilityLiveRegion="polite">
              This workspace has no connected account yet.
            </BodyText>
          ) : null}
        </>
      ) : null}
    </OnboardingStep>
  );
}
