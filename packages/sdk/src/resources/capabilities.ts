import type { HttpClient } from "../client.js";
import type { CapabilityMatrix, ResolveCapabilitiesInput, ResolvedCapabilities } from "../types.js";

export class Capabilities {
  constructor(private readonly http: HttpClient) {}

  /** Public provider and profile matrix, independent of any connected account. */
  async list(): Promise<CapabilityMatrix> {
    const matrix = (await this.http.get("/api/v1/capabilities", {
      auth: false,
    })) as CapabilityMatrix;
    return {
      profiles: matrix.profiles ?? [],
      capabilities: matrix.capabilities ?? [],
    };
  }

  /** Resolve formats, settings and readiness for the selected accounts and draft segments. */
  async resolve(input: ResolveCapabilitiesInput): Promise<ResolvedCapabilities> {
    const result = (await this.http.post(
      "/api/v1/capabilities/resolve",
      input,
    )) as ResolvedCapabilities;
    return { accounts: result.accounts ?? [] };
  }
}
