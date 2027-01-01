import { Share } from "react-native";

import { errorHaptic } from "@/lib/haptics";

/** Opens the phone's own share sheet. Closing it is not a problem to report. */
export async function shareLink(url: string): Promise<void> {
  try {
    await Share.share(process.env.EXPO_OS === "ios" ? { url } : { message: url });
  } catch {
    void errorHaptic();
  }
}
