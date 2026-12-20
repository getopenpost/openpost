import { validatePage } from "../pagination.js";
import type { HttpClient } from "../client.js";
import type {
  DestinationOptionGroups,
  MentionLookup,
  ProviderInfo,
  ProviderReadiness,
  PublishingOptionsPage,
  PublishingOptionsQuery,
  SocialAccount,
} from "../types.js";

/** Connected social accounts. Accounts are connected in the web app, not the SDK. */
export class Accounts {
  constructor(private readonly http: HttpClient) {}

  /** Lists the workspace's connected social accounts. */
  async list(workspaceId: string): Promise<SocialAccount[]> {
    return (await this.http.get("/api/v1/accounts", {
      query: { workspace_id: workspaceId },
    })) as SocialAccount[];
  }

  /**
   * Finds native mention targets. Omit the query for Discord bot role and broadcast suggestions.
   * Keep the chosen candidate's `target` for the post's mention spans.
   * @see {@link https://openpo.st/docs/automate/sdk/posts#selected-mentions}
   */
  async lookupMentions(accountId: string, query?: string): Promise<MentionLookup> {
    return (await this.http.get(`/api/v1/accounts/${encodeURIComponent(accountId)}/mentions`, {
      query: { query },
    })) as MentionLookup;
  }

  /** Lists the networks available on the instance. */
  async providers(workspaceId?: string): Promise<ProviderInfo[]> {
    return (await this.http.get("/api/v1/accounts/providers", {
      query: { workspace_id: workspaceId },
    })) as ProviderInfo[];
  }

  /** Returns setup state and blockers for each network in the workspace. */
  async readiness(workspaceId: string): Promise<ProviderReadiness[]> {
    const page = (await this.http.get("/api/v1/provider-readiness", {
      query: { workspace_id: workspaceId },
    })) as { providers?: ProviderReadiness[] };
    return page.providers ?? [];
  }

  /**
   * Returns the account's per-account settings choices, such as regions and languages. Read it before writing provider-specific variant `settings`.
   * @param query Optional `region_code` and `language` filters.
   */
  async destinationOptions(
    accountId: string,
    query: { region_code?: string; language?: string } = {},
  ): Promise<DestinationOptionGroups> {
    const page = (await this.http.get(
      `/api/v1/accounts/${encodeURIComponent(accountId)}/destination-options`,
      {
        query: { region_code: query.region_code, language: query.language },
      },
    )) as { options?: DestinationOptionGroups };
    return page.options ?? {};
  }

  /** Search a resolved setting's options_source. Instagram professional account lookup takes one exact username. */
  async publishingOptions(
    accountId: string,
    source: string,
    query: PublishingOptionsQuery = {},
  ): Promise<PublishingOptionsPage> {
    validatePage(query, 100);
    const page = (await this.http.get(
      `/api/v1/accounts/${encodeURIComponent(accountId)}/publishing-options/${encodeURIComponent(source)}`,
      { query: { ...query } },
    )) as PublishingOptionsPage;
    return { ...page, options: page.options ?? [] };
  }
}
