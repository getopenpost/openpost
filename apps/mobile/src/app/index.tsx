import { Redirect, router } from "expo-router";
import { useSyncExternalStore } from "react";

import { OnboardingStep } from "@/components/onboarding/step";
import { LaunchPlaceholder } from "@/components/query-state";
import { Button } from "@/components/ui";
import { getServer, subscribeServer } from "@/lib/server";
import {
  getToken,
  getWorkspaceId,
  subscribeToken,
  subscribeWorkspaceId,
} from "@/lib/api/token-store";
import { destinationState } from "@/lib/first-use";
import { useLaunchSession } from "@/lib/launch-session";
import { getQueryOnline, subscribeQueryOnline } from "@/lib/query-lifecycle";
import { useAccounts } from "@/lib/queries";
import { useRevealApp } from "@/lib/splash";

export default function Gate() {
  const launch = useLaunchSession();
  const server = useSyncExternalStore(subscribeServer, getServer);
  const token = useSyncExternalStore(subscribeToken, getToken);
  const workspaceId = useSyncExternalStore(subscribeWorkspaceId, getWorkspaceId);
  const online = useSyncExternalStore(subscribeQueryOnline, getQueryOnline);
  const canCheckAccounts =
    launch.state.status === "ready" && Boolean(server && token && workspaceId);
  const accounts = useAccounts(canCheckAccounts);
  const pending =
    launch.state.status === "loading" ||
    (canCheckAccounts && accounts.isPending && accounts.data === undefined);

  const leaving = !server || !token || !workspaceId || accounts.data !== undefined;
  useRevealApp(!pending && (launch.state.status === "error" || !leaving));

  if (pending) return <LaunchPlaceholder pending offline={!online} />;

  if (launch.state.status === "error") {
    return (
      <OnboardingStep
        title="Could not start OpenPost"
        detail={launch.state.error.message}
        footer={
          server && !server.isHosted ? (
            <Button
              title="Edit proxy headers"
              intent="quiet"
              onPress={() => router.push("/proxy-headers")}
            />
          ) : null
        }
      >
        <Button title="Try again" intent="focal" onPress={launch.reload} />
      </OnboardingStep>
    );
  }

  if (!server) return <Redirect href="/onboarding/server" />;
  if (!token) return <Redirect href="/onboarding/login" />;
  if (!workspaceId) return <Redirect href="/onboarding/workspace" />;

  if (accounts.data !== undefined) {
    const destination = destinationState(accounts.data, server.baseUrl);
    return (
      <Redirect
        href={destination.kind === "ready" ? destination.route : "/onboarding/destination"}
      />
    );
  }

  return (
    <OnboardingStep
      title="Could not check accounts"
      detail={
        accounts.error instanceof Error
          ? accounts.error.message
          : "Check your connection and try again."
      }
      footer={
        <Button
          title="Back to workspaces"
          intent="quiet"
          onPress={() =>
            router.replace({
              pathname: "/onboarding/workspace",
              params: { mode: "switch" },
            })
          }
        />
      }
    >
      <Button
        title="Try again"
        intent="focal"
        loading={accounts.isFetching}
        onPress={() => void accounts.refetch()}
      />
    </OnboardingStep>
  );
}
