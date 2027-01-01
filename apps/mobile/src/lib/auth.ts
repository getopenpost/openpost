import { throwIfAborted, createAbortError } from "@openpost/query-catalog";
import {
  api,
  apiActorIdentityIsCurrent,
  captureApiRequestIdentity,
  clearTokenForIdentity,
  commitTokenForIdentity,
  errorMessage,
} from "./api/client";
import Constants from "expo-constants";
import { Platform } from "react-native";

let purgeSignedOutDeviceData: () => Promise<void> = async () => undefined;

export function registerSignedOutDeviceDataPurge(purge: () => Promise<void>): void {
  purgeSignedOutDeviceData = purge;
}

export type LoginResult =
  | { kind: "signed-in" }
  | { kind: "mfa"; mfaToken: string; methods: string[] }
  | { kind: "email-verification" };

export async function login(
  email: string,
  password: string,
  signal?: AbortSignal,
): Promise<LoginResult> {
  throwIfAborted(signal);
  const identity = captureApiRequestIdentity();
  const { data, error, response } = await api().POST("/auth/login", {
    body: { email, password },
    signal,
  });
  throwIfAborted(signal);
  requireCurrentIdentity(identity);
  if (error || !data) throw new Error(errorMessage(response, "Sign in failed", error));
  if (data.requires_mfa) {
    return {
      kind: "mfa",
      mfaToken: data.mfa_token ?? "",
      methods: data.mfa_methods ?? ["totp"],
    };
  }
  if (data.requires_email_verification) return { kind: "email-verification" };
  if (!data.token) throw new Error("Sign in did not return a session");
  requireCommittedIdentity(
    await commitTokenForIdentity(data.token, identity, () => signal?.aborted !== true),
  );
  return { kind: "signed-in" };
}

export async function verifyTotp(
  mfaToken: string,
  code: string,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  const identity = captureApiRequestIdentity();
  const { data, error, response } = await api().POST("/auth/login/totp", {
    body: { mfa_token: mfaToken, code },
    signal,
  });
  throwIfAborted(signal);
  requireCurrentIdentity(identity);
  if (error || !data) throw new Error(errorMessage(response, "Invalid code", error));
  if (!data.token) throw new Error("Verification did not return a session");
  requireCommittedIdentity(
    await commitTokenForIdentity(data.token, identity, () => signal?.aborted !== true),
  );
}

export type PairingState = {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
};

export type PairPoll =
  | { status: "pending"; intervalMs: number }
  | { status: "approved" }
  | { status: "denied" }
  | { status: "expired" };

export async function startPairing(
  clientName = "OpenPost Mobile",
  signal?: AbortSignal,
): Promise<PairingState> {
  throwIfAborted(signal);
  const identity = captureApiRequestIdentity();
  const { data, error, response } = await api().POST("/cli/auth/start", {
    body: {
      client_name: clientName,
      client_os: Platform.OS,
      client_version: Constants.expoConfig?.version ?? "unknown",
    },
    signal,
  });
  throwIfAborted(signal);
  requireCurrentIdentity(identity);
  if (error || !data) throw new Error(errorMessage(response, "Could not start pairing", error));
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUrl: data.verification_url,
  };
}

export async function pollPairing(deviceCode: string, signal?: AbortSignal): Promise<PairPoll> {
  throwIfAborted(signal);
  const identity = captureApiRequestIdentity();
  const { data, error, response } = await api().POST("/cli/auth/poll", {
    body: { device_code: deviceCode },
    signal,
  });
  throwIfAborted(signal);
  requireCurrentIdentity(identity);
  if (error || !data) throw new Error(errorMessage(response, "Pairing check failed", error));
  switch (data.status) {
    case "authorization_pending":
      return { status: "pending", intervalMs: (data.interval ?? 5) * 1000 };
    case "access_denied":
      return { status: "denied" };
    case "expired_token":
      return { status: "expired" };
    default:
      if (data.token) {
        requireCommittedIdentity(
          await commitTokenForIdentity(data.token, identity, () => signal?.aborted !== true),
        );
        return { status: "approved" };
      }
      return { status: "pending", intervalMs: (data.interval ?? 5) * 1000 };
  }
}

export async function signOut(): Promise<boolean> {
  const identity = captureApiRequestIdentity();
  try {
    await api().POST("/auth/logout");
  } catch {
    // A network failure does not prevent clearing the captured local session.
  }
  const cleared = await clearTokenForIdentity(identity);
  if (cleared) await purgeSignedOutDeviceData();
  return cleared;
}

function requireCurrentIdentity(identity: ReturnType<typeof captureApiRequestIdentity>): void {
  if (!apiActorIdentityIsCurrent(identity)) throw sessionChanged();
}

function requireCommittedIdentity(committed: boolean): void {
  if (!committed) throw sessionChanged();
}

function sessionChanged(): Error {
  return createAbortError("The sign-in session changed");
}
