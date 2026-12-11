/**
 * Provider identity of a mention, as returned by `accounts.lookupMentions`.
 */
export interface MentionTarget {
  provider: "bluesky" | "mastodon" | "linkedin" | "discord";
  /** Discord also uses `role`, and `everyone` with ID `everyone` or `here`. */
  kind: "person" | "page" | "role" | "everyone";
  id: string;
  /** Connected Mastodon instance origin or Discord guild ID for broadcast mentions. */
  authority?: string;
  handle?: string;
}
/** One mention in a body. `start` and `end` are UTF-8 byte offsets. */
export interface MentionSpan {
  start: number;
  end: number;
  text: string;
  target: MentionTarget;
}
/** Mention spans for a segment or variant body (`version` is 1). */
export interface Mentions {
  version: 1;
  spans: MentionSpan[];
}
/** Per-segment settings, including `mentions`. */
export interface PostSegmentSettings {
  mentions?: Mentions;
  [key: string]: unknown;
}
/** One account matched by a mention search; keep its `target`. */
export interface MentionCandidate {
  label: string;
  detail: string;
  target: MentionTarget;
}
/** Result of `accounts.lookupMentions`. */
export interface MentionLookup {
  candidates: MentionCandidate[];
  mode: "accounts" | "exact_company";
}
/** A variant's override of a shared segment's body, mentions, or media. */
export interface PostVariantSourceOverride {
  publication_segment_id: string;
  body_override?: string;
  mentions?: Mentions;
  media_inherited: boolean;
  media?: PostMediaInput[];
}
// Hand-written shapes for the SDK v1 surface. Response types mirror the wire
// format served by the API (apps/web/openapi.json components.schemas); new
// contract fields are added as optional so widening never breaks consumers.
// src/types-parity.test.ts fails the build when a declared field is absent
// from the matching schema or a required schema field is missing here.

/** Content format of a post, such as `short_text` or `thread`. */
export type ContentProfile =
  | "short_text"
  | "thread"
  | "link_share"
  | "image_post"
  | "carousel"
  | "story"
  | "short_video"
  | "long_video";

/** Lifecycle status of a post. `published` and `failed` are final. */
export type PostStatus = "draft" | "ready" | "scheduled" | "publishing" | "published" | "failed";

/** Where a record was created. SDK records use `sdk`. */
export type CreationSource = "web" | "api" | "sdk" | "mcp" | "cli" | "autopost" | "unknown";

/** Lifecycle status of one account's variant. */
export type PostVariantStatus =
  | "draft"
  | "ready"
  | "scheduled"
  | "publishing"
  | "published"
  | "failed";

/** Background job status. `completed` and `failed` are final. */
export type JobStatus = "pending" | "processing" | "completed" | "failed";

/** Reference to an uploaded media item to attach, by `media_id`. */
export interface PostMediaInput {
  media_id: string;
  role?: string;
  alt_text?: string;
  thumbnail_timestamp_ms?: number;
  settings?: Record<string, unknown>;
}

/**
 * Shared segment (one thread part or the single body) sent when creating or updating a post.
 */
export interface PostSegmentInput {
  id?: string;
  body?: string;
  title?: string;
  description?: string;
  url?: string;
  settings?: PostSegmentSettings;
  media?: PostMediaInput[];
}

/** Per-account override of a segment. */
export interface PostVariantSegmentInput {
  id?: string;
  publication_segment_id?: string;
  body?: string;
  title?: string;
  description?: string;
  url?: string;
  body_override?: string | null;
  title_override?: string | null;
  description_override?: string | null;
  url_override?: string | null;
  source_overrides?: PostVariantSourceOverride[];
  settings?: PostSegmentSettings;
  media_inherited?: boolean;
  media?: PostMediaInput[];
}

/**
 * Per-account variant to save. `social_account_id` is required; add `target_key` when the account has several subdestinations.
 */
export interface PostVariantInput {
  social_account_id: string;
  target_key?: string;
  profile?: string;
  output_profile?: string;
  format_locked?: boolean;
  schedule_override?: string;
  body?: string;
  title?: string;
  description?: string;
  settings?: Record<string, unknown>;
  media?: PostMediaInput[];
  segments?: PostVariantSegmentInput[];
}

/**
 * Input for `posts.create`. Creating never publishes. Pass `social_account_ids` or `social_set_id` to choose destinations.
 */
export interface CreatePostInput {
  workspace_id: string;
  title: string;
  content_profile: string;
  source_text: string;
  intent?: string;
  creation_preset?: string;
  source_url?: string;
  goal?: string;
  audience?: string;
  scheduled_at?: string;
  random_delay_minutes?: number;
  metadata?: Record<string, unknown>;
  social_account_ids?: string[];
  social_set_id?: string;
  media?: PostMediaInput[];
  segments?: PostSegmentInput[];
  renditions?: PostVariantInput[];
}

/**
 * Input for `posts.update`. `expected_revision` is the revision you last read; a stale value fails with `conflict`.
 */
export interface UpdatePostInput {
  expected_revision: number;
  force?: boolean;
  title?: string;
  content_profile?: string;
  source_text?: string;
  source_url?: string;
  goal?: string;
  audience?: string;
  scheduled_at?: string | null;
  clear_schedule?: boolean;
  random_delay_minutes?: number;
  metadata?: Record<string, unknown>;
  social_set_id?: string;
  segments?: PostSegmentInput[];
  renditions?: PostVariantInput[];
}

/** Filters and paging for `posts.list`. */
export interface ListPostsQuery {
  workspace_id?: string;
  status?: string;
  activity_bucket?: string;
  content_profile?: string;
  platform?: string;
  calendar_from?: string;
  calendar_before?: string;
  limit?: number;
  offset?: number;
}

/** A variant's resolved segment. */
export interface PostVariantSegment {
  id: string;
  publication_segment_id: string;
  position: number;
  body: string;
  title: string;
  description: string;
  media_inherited: boolean;
  settings: PostSegmentSettings;
  status: string;
  error_retryable: boolean;
  media: MediaSummary[];
  url?: string;
  body_override?: string | null;
  title_override?: string | null;
  description_override?: string | null;
  url_override?: string | null;
  output_media?: MediaSummary[];
  external_id?: string;
  external_url?: string;
  error_message?: string;
  error_kind?: string;
  error_code?: string;
  source_overrides?: PostVariantSourceOverride[];
}

/** A saved shared segment of a post. */
export interface PostSegment {
  id: string;
  position: number;
  body: string;
  title: string;
  description: string;
  settings: PostSegmentSettings;
  media: MediaSummary[];
  url?: string;
}

/** Compact media description attached to a post or variant. */
export interface MediaSummary {
  id: string;
  mime_type: string;
  size: number;
  original_filename: string;
  url?: string;
  alt_text?: string;
  role?: string;
  width?: number;
  height?: number;
  duration_ms?: number;
  aspect_ratio?: string;
  settings?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Provider delivery details recorded for a variant. */
export interface ProviderDelivery {
  target_key: string;
  state: string;
  recovery_action: string;
  current_attempt_id?: string;
  current_attempt_number?: number;
  current_attempt_created_at?: string;
  external_id?: string;
  external_url?: string;
  error_kind?: string;
  error_code?: string;
  error_http_status?: number;
}

/** Repost-specific override for a variant. */
export interface RepostOverride {
  mode: string;
  target_account_ids?: string[];
  rule?: Record<string, unknown>;
}

/** Account identity shown on a variant. */
export interface PostVariantAccountIdentity {
  platform: string;
  display_name: string;
  avatar_url?: string;
}

/**
 * A post's variant for one account, with its status, provider result (`external_id`, `external_url`), and error fields. The API calls it a rendition.
 */
export interface PostVariant {
  account?: PostVariantAccountIdentity;
  id: string;
  social_account_id: string;
  platform: string;
  profile: string;
  body: string;
  title: string;
  description: string;
  settings: Record<string, unknown>;
  status: string;
  publication_id?: string;
  target_key?: string;
  output_profile?: string;
  format_locked?: boolean;
  schedule_override?: string;
  segments?: PostVariantSegment[];
  media?: MediaSummary[];
  delivery?: ProviderDelivery;
  external_id?: string;
  external_url?: string;
  error_message?: string;
  error_kind?: string;
  error_code?: string;
  error_action?: string;
  error_http_status?: number;
  error_retry_at?: string;
  error_retryable?: boolean;
}

/**
 * A saved post. Pass its `revision` to `publishNow`, `schedule`, `cancel`, and `remove`; per-account results are in `renditions`.
 */
export interface Post {
  id: string;
  workspace_id: string;
  created_by: string;
  creation_source: CreationSource;
  title: string;
  intent: string;
  content_profile: string;
  source_text: string;
  source_url?: string;
  goal?: string;
  audience?: string;
  metadata?: Record<string, unknown>;
  status: PostStatus;
  revision: number;
  creation_preset?: string;
  social_set_id?: string;
  segments?: PostSegment[];
  media?: MediaSummary[];
  random_delay_minutes?: number;
  random_delay_inherited?: boolean;
  repost_override?: RepostOverride;
  review_state?: string;
  review_id?: string;
  review_epoch?: number;
  failure_dismissed_at?: string;
  scheduled_at?: string;
  actual_run_at?: string;
  created_at: string;
  updated_at: string;
  renditions: PostVariant[];
}

/** One problem found by `posts.validate`. */
export interface ValidationIssue {
  severity: string;
  code: string;
  message: string;
  provider?: string;
  profile?: string;
  field?: string;
}

/** Result of `posts.validate`. */
export interface PostValidation {
  valid: boolean;
  issues: ValidationIssue[];
}

/** Result of a post action. `job_id` is set when work was queued; pass it to `jobs.wait`. */
export interface PostAction {
  message: string;
  job_id?: string;
  revision?: number;
}

/** Who caused a post event. */
export interface PostEventActor {
  type?: string;
  id?: string;
  label?: string;
}

/** Account a post event refers to. */
export interface PostEventDestination {
  rendition_id: string;
  social_account_id: string;
  target_key: string;
  platform: string;
  label: string;
  status: string;
}

/** One entry in a post's event history (`posts.events`). */
export interface PostEvent {
  id: string;
  workspace_id: string;
  publication_id: string;
  rendition_id?: string;
  type: string;
  status: string;
  summary: string;
  actor?: PostEventActor;
  platform?: string;
  revision?: number;
  scheduled_at?: string;
  destination?: PostEventDestination;
  delivery?: Record<string, unknown>;
  superseded?: boolean;
  error?: Record<string, unknown>;
  created_at: string;
}

/** A connected social account. */
export interface SocialAccount {
  id: string;
  publishing_backend?: string;
  platform: string;
  slug?: string;
  account_id?: string;
  account_username?: string;
  account_avatar_url?: string;
  account_kind?: string;
  alias?: string;
  instance_url?: string;
  is_active?: boolean;
  limit_profile?: string;
  messaging_supported?: boolean;
  messages_enabled?: boolean;
  thread_replies_supported?: boolean;
  grant_destination_count?: number;
  shared_grant?: boolean;
  provider_installation_id?: string;
  capability_checked_at?: string;
  fediverse_software?: string;
  /**
   * @deprecated The wire format never sends `username`; AccountResponse
   * carries `account_username`. Kept as `never` for one release so stale
   * reads fail the build instead of compiling against `undefined`.
   */
  username?: never;
  /**
   * @deprecated The wire format never sends `display_name`; use
   * `account_username` or `alias`. Kept as `never` for one release so stale
   * reads fail the build instead of compiling against `undefined`.
   */
  display_name?: never;
  /**
   * @deprecated The wire format never sends `status`; AccountResponse
   * carries `is_active`. Kept as `never` for one release so stale reads fail
   * the build instead of compiling against `undefined`.
   */
  status?: never;
  [key: string]: unknown;
}

/** A network available on the instance. */
export interface ProviderInfo {
  platform: string;
  display_name?: string;
  [key: string]: unknown;
}

/** One choice for an account's provider-specific setting. */
export interface DestinationOption {
  key?: string;
  label?: string;
  [key: string]: unknown;
}

/** Setting choices for an account, from `accounts.destinationOptions`. */
export interface DestinationOptionGroups {
  [group: string]: DestinationOption[];
}

/** Setup state and blockers for a network, from `accounts.readiness`. */
export interface ProviderReadiness {
  platform?: string;
  status?: string;
  [key: string]: unknown;
}

/** A saved group of accounts with destination defaults. */
export interface SocialSet {
  id: string;
  workspace_id: string;
  name?: string;
  [key: string]: unknown;
}

/** A media library item. */
export interface MediaItem {
  id: string;
  workspace_id: string;
  mime_type: string;
  size: number;
  original_filename: string;
  alt_text?: string;
  url?: string;
  thumbnail_url?: string;
  processing_status?: string;
  [key: string]: unknown;
}

/** A page of media library items. */
export interface MediaPage {
  media: MediaItem[];
  total: number;
}

/** Uploaded media. Use `id` as `media_id` when attaching it to a post. */
export interface MediaUploadResult {
  width?: number;
  height?: number;
  parent_media_id?: string;
  source?: string;
  asset_kind?: string;
  retention_class?: "library" | "temporary";
  id: string;
  mime_type: string;
  url: string;
  size: number;
  deduped?: boolean;
  alt_text?: string;
  original_filename?: string;
  processing_status?: string;
  [key: string]: unknown;
}

/** A background job. Publishing actions return its ID as `job_id`. */
export interface Job {
  id: string;
  type: string;
  status: JobStatus;
  run_at?: string;
  attempts?: number;
  max_attempts?: number;
  last_error?: string;
  created_at?: string;
  publication_id?: string;
  payload?: string;
  locked_at?: string;
  [key: string]: unknown;
}

/** Filters and paging for `jobs.list`. */
export interface ListJobsQuery {
  workspace_id?: string;
  status?: string;
  limit?: number;
  offset?: number;
}

/** A workspace the token can open. */
export interface Workspace {
  id: string;
  name: string;
  created_at?: string;
  organization_id?: string;
  organization_name?: string;
  /** The caller's role in the workspace's Organization. */
  organization_role?: "owner" | "admin" | "member";
  avatar_url?: string;
  color?: string;
  role?: string;
  can_edit?: boolean;
  can_connect?: boolean;
  can_approve?: boolean;
  review_only_access?: boolean;
  client_reviews_enabled?: boolean;
  sso_required?: boolean;
  sso_authenticated?: boolean;
  sso_identity_linked?: boolean;
  sso_provider_id?: string;
  sso_provider_name?: string;
}

/** Polling bounds for `jobs.wait` and `posts.wait`. */
export interface WaitOptions {
  /** Give up after this many milliseconds with a `timeout` error. Default 120000. */
  timeoutMs?: number;
  /** Delay between polls in milliseconds. Default 3000. */
  intervalMs?: number;
}

/** Input for `media.prepareImage`: the target account and output profile. */
export interface PrepareMediaImageInput {
  account_id: string;
  output_profile: string;
  settings?: Record<string, unknown>;
  alt_text?: string;
}
/** A derivative image fitted to one account and format. The original is kept. */
export interface PreparedMediaImage {
  media: MediaUploadResult;
  status: "ready";
}

/** One stored Inbox item, such as a comment or review. */
export interface EngagementItem {
  account_username?: string;
  archived_at?: string;
  attachments: EngagementAttachment[] | null;
  author_avatar_url: string;
  author_handle: string;
  author_name: string;
  author_remote_id: string;
  body: string;
  can_delete: boolean;
  can_delete_reply?: boolean;
  can_hide: boolean;
  can_like: boolean;
  can_reply: boolean;
  can_unlike: boolean;
  conversation_remote_id: string;
  created_at: string;
  deleted_at?: string;
  edited_at?: string;
  hidden: boolean;
  id: string;
  is_ours: boolean;
  kind?: string;
  last_seen_at: string;
  liked: boolean;
  parent_remote_id: string;
  platform: string;
  provider_post_url?: string;
  publication_excerpt?: string;
  publication_id?: string;
  publication_title?: string;
  read_at?: string;
  remote_created_at?: string;
  remote_id: string;
  rendition_id?: string;
  reply_job_id?: string;
  reply_operation_state?: string;
  social_account_id: string;
  subject?: EngagementSubject;
  updated_at: string;
  workspace_id: string;
}
/** Attachment on an Inbox item. */
export interface EngagementAttachment {
  alt_text?: string;
  mime_type?: string;
  name?: string;
  thumbnail?: string;
  type: string;
  url: string;
}
/** What an Inbox item is about. */
export interface EngagementSubject {
  kind: string;
  parent?: PostReference;
  remote_id: string;
  review?: ReviewContext;
  root?: PostReference;
  url?: string;
  visibility?: string;
}
/** Review details for an Inbox review item. */
export interface ReviewContext {
  anonymous: boolean;
  owner_reply?: ReviewReply;
  stars?: number;
}
/** Owner reply on a review. */
export interface ReviewReply {
  policy_violation?: string;
  state: string;
  text: string;
  updated_at?: string;
}
/** Link from an Inbox item to a post. */
export interface PostReference {
  cid: string;
  uri: string;
}
/** A page of Inbox items; follow `next_cursor` for older ones. */
export interface EngagementPage {
  items: EngagementItem[] | null;
  next_cursor?: string;
  sync_states: EngagementSyncState[] | null;
  total: number;
}
/** One Inbox item with its detail. */
export interface EngagementDetail {
  item: EngagementItem;
  parents: EngagementItem[] | null;
}
/** Collection state for an Inbox source. */
export interface EngagementSyncState {
  error_code: string;
  error_message: string;
  feed?: string;
  id: string;
  last_success_at?: string;
  next_sync_at?: string;
  platform: string;
  rendition_id: string;
  social_account_id: string;
  status: string;
}
/** Result of a refresh request for one capability. */
export interface RefreshCapabilityOutcome {
  error_code?: string;
  job_ids?: string[] | null;
  queued: number;
  status: "queued" | "failed" | "unavailable";
}
