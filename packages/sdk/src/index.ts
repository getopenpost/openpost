import { HttpClient, type OpenPostClientOptions } from "./client.js";
import { OpenPostError } from "./errors.js";
import { Capabilities } from "./resources/capabilities.js";
import { Accounts } from "./resources/accounts.js";
import { Inbox } from "./resources/inbox.js";
import { Jobs } from "./resources/jobs.js";
import { Links } from "./resources/links.js";
import { Media } from "./resources/media.js";
import { Posts } from "./resources/posts.js";
import { SocialSets } from "./resources/social-sets.js";
import { Workspaces } from "./resources/workspaces.js";

/**
 * Options for {@link OpenPost}, including connection settings.
 */
export interface OpenPostOptions extends OpenPostClientOptions {
  /** Default workspace ID. Falls back to `OPENPOST_WORKSPACE_ID`, then `OPENPOST_WORKSPACE`. */
  workspaceId?: string;
}

function env(name: string): string | undefined {
  try {
    const value = globalThis.process?.env?.[name];
    return value && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * TypeScript client for the OpenPost API, with one property per resource.
 * @example
 * import { OpenPost } from "@getopenpost/sdk";
 *
 * const openpost = new OpenPost({
 *   token: process.env.OPENPOST_TOKEN,
 *   workspaceId: process.env.OPENPOST_WORKSPACE_ID,
 * });
 * const workspaces = await openpost.workspaces.list();
 * @see {@link https://openpo.st/docs/automate/sdk}
 */
export class OpenPost {
  /** List and create workspaces. */
  readonly workspaces: Workspaces;
  /** Connected social accounts, mention lookup, and destination options. */
  readonly accounts: Accounts;
  /** Publishing rules and account-specific resolution. */
  readonly capabilities: Capabilities;
  /** Social Sets: saved groups of accounts and destination defaults. */
  readonly socialSets: SocialSets;
  /**
   * Create, validate, schedule, publish, and inspect posts. See {@link https://openpo.st/docs/automate/sdk/posts}.
   */
  readonly posts: Posts;
  /**
   * Upload and manage media. See {@link https://openpo.st/docs/automate/sdk/posts#upload-and-attach-media}.
   */
  readonly media: Media;
  /**
   * Inspect and wait on background jobs. See {@link https://openpo.st/docs/automate/sdk/reliability}.
   */
  readonly jobs: Jobs;
  /**
   * Read and act on Inbox activity such as reviews. See {@link https://openpo.st/docs/automate/sdk#read-inbox-activity}.
   */
  readonly inbox: Inbox;
  /** Create and manage tracked links, QR codes, and click reports. */
  readonly links: Links;

  private readonly defaultWorkspaceId: string | undefined;

  /**
   * @param options Token, origin, and workspace. Each falls back to its `OPENPOST_*` environment variable.
   */
  constructor(options: OpenPostOptions = {}) {
    const http = new HttpClient(options);
    this.workspaces = new Workspaces(http);
    this.accounts = new Accounts(http);
    this.capabilities = new Capabilities(http);
    this.socialSets = new SocialSets(http);
    this.posts = new Posts(http, (id) => this.workspaceId(id));
    this.media = new Media(http);
    this.jobs = new Jobs(http);
    this.inbox = new Inbox(http);
    this.links = new Links(http);
    this.defaultWorkspaceId =
      options.workspaceId ?? env("OPENPOST_WORKSPACE_ID") ?? env("OPENPOST_WORKSPACE");
  }

  /**
   * Returns `override`, else the configured default workspace ID.
   * @throws OpenPostError with code `missing_config` when neither is set.
   */
  workspaceId(override?: string): string {
    const value = override ?? this.defaultWorkspaceId;
    if (!value) {
      throw new OpenPostError(
        "Missing workspace id. Pass workspaceId or set OPENPOST_WORKSPACE_ID.",
        { code: "missing_config" },
      );
    }
    return value;
  }
}

export { HttpClient } from "./client.js";
export type { CreateOptions, OpenPostClientOptions } from "./client.js";
export { OpenPostError, dispositionFor } from "./errors.js";
export type { OpenPostErrorCode, OpenPostRetryDisposition } from "./errors.js";
export type {
  CreatePostInput,
  ListPostsQuery,
  Post,
  PostAction,
  PostEvent,
  PostSegment,
  PostSegmentInput,
  PostStatus,
  PostValidation,
  PostVariant,
  PostVariantInput,
  PostVariantSegment,
  PostVariantSegmentInput,
  PostVariantStatus,
  UpdatePostInput,
} from "./types.js";
export type { MediaSummary, ProviderDelivery, RepostOverride } from "./types.js";
export { SDK_VERSION } from "./version.js";
export type {
  Capability,
  CapabilityMatrix,
  CreateSocialSetInput,
  SocialSetAccountInput,
  TextConstraint,
  MediaConstraint,
  SettingDefinition,
  SettingNotice,
  SettingCondition,
  ReadinessDecision,
  ResolveCapabilitiesInput,
  ResolveCapabilitySegmentInput,
  ResolvedAccountCapability,
  ResolvedCapabilities,
  PublishingOption,
  PublishingOptionsPage,
  PublishingOptionsQuery,
  ContentProfile,
  CreationSource,
  DestinationOption,
  DestinationOptionGroups,
  Job,
  JobStatus,
  ListJobsQuery,
  ListMediaQuery,
  MediaItem,
  MediaPage,
  MediaUploadResult,
  ProviderInfo,
  ProviderReadiness,
  SocialAccount,
  SocialSet,
  ValidationIssue,
  WaitOptions,
  Workspace,
} from "./types.js";
export type { MediaAssetKind, MediaSource, UploadMediaInput } from "./resources/media.js";
export { describeVariant, summarizePost } from "./outcomes.js";
export type {
  PostOutcomeStatus,
  PostOutcomeSummary,
  VariantOutcome,
  VariantOutcomeState,
} from "./outcomes.js";
export { iterateOffsetPages } from "./pagination.js";
export type { OffsetPageOptions, CursorPage, ListPage } from "./pagination.js";

export type {
  MentionTarget,
  MentionSpan,
  Mentions,
  MentionCandidate,
  MentionLookup,
  PostSegmentSettings,
  PostVariantSourceOverride,
} from "./types.js";

export type { PrepareMediaImageInput, PreparedMediaImage } from "./types.js";

export type { InboxFilters, InboxListQuery, InboxActionInput } from "./resources/inbox.js";
export type {
  EngagementItem,
  EngagementAttachment,
  EngagementSubject,
  ReviewContext,
  ReviewReply,
  PostReference,
  EngagementPage,
  EngagementDetail,
  UnresolvedReply,
  EngagementSyncState,
  RefreshCapabilityOutcome,
} from "./types.js";

export type { ListLinksQuery, LinkReportQuery } from "./resources/links.js";
export type {
  TrackedLink,
  TrackedLinkInput,
  TrackedLinkUpdate,
  TrackedLinkTarget,
  TrackedLinkLibrary,
  LinkDomain,
  TrackedLinkReport,
  LinkDay,
  LinkBreakdown,
  LinkPlacement,
  LinkNetworkResult,
  LinkVersion,
} from "./types.js";
