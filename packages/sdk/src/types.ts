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
  /** The failed post this draft corrects. `renditions` may only name destinations that refused it. */
  corrects_publication_id?: string;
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
  search?: string;
  cursor?: string;
  created_from?: string;
  created_before?: string;
  /** Earliest occurrences first. Use offset for this order or a calendar range. */
  calendar_order?: boolean;
  calendar_from?: string;
  calendar_before?: string;
  /** 1 to 200. Default 50. */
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
  /** Extra parts the network did not accept for a post that is live. */
  refused_parts?: ("thumbnail" | "captions" | "translations" | "playlist" | "reply_limit")[];
  external_id?: string;
  external_url?: string;
  remote_unavailable_at?: string;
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
  /** The failed post this one corrects. It never sends to a destination that post already reached. */
  corrects_publication_id?: string;
  /** The best result a network has reported, on signed-in list reads. Engagements stand in when there are no views. */
  /** The author's own post on another network, when this post is a copy of it. */
  copied_from?: { platform: string; account_id: string; url?: string };
  headline_metric?: { kind: "views" | "engagements"; value: number };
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
  fallback_message?: string;
  parameters?: Record<string, unknown>;
  scope?: string;
  scope_id?: string;
  output_profile?: string;
  segment_id?: string;
  media_id?: string;
  provider?: string;
  profile?: string;
  field?: string;
}

/** Result of `posts.validate`. */
export interface PostValidation {
  valid: boolean;
  issues: ValidationIssue[];
}

/** Result of a post action. `job_id` is the first delivery job it queued; every account has its own, so follow the post with `posts.wait`. */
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
  zernio_managed?: boolean;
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
  messaging_only?: boolean;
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
  auth_mode?: string;
  configured?: boolean;
  capabilities?: string[];
  connection_modes?: string[];
  configured_connection_modes?: string[];
  connection_readiness?: Record<string, ReadinessDecision>;
  readiness?: ReadinessDecision;
  display_name?: string;
  [key: string]: unknown;
}

/** One choice for an account's provider-specific setting. */
export interface DestinationOption {
  /** @deprecated Use value. */
  key?: string;
  value?: string;
  label?: string;
  [key: string]: unknown;
}

/** Setting choices for an account, from `accounts.destinationOptions`. */
export interface DestinationOptionGroups {
  [group: string]: DestinationOption[];
}

/** Setup state and blockers for a network, from `accounts.readiness`. */
export interface ProviderReadiness {
  provider?: string;
  state?: string;
  advertisable?: boolean;
  connectable?: boolean;
  blocking_issues?: string[];
  configured_app_state?: string;
  connected_accounts?: number;
  facts?: ReadinessDecision["facts"];
  accounts?: { social_account_id: string; analytics?: ReadinessDecision }[];
  profiles?: {
    social_account_id: string;
    output_profile: string;
    immediate: ReadinessDecision;
    scheduled: ReadinessDecision;
  }[];
  /** @deprecated Use provider. */
  platform?: string;
  /** @deprecated Use state. */
  status?: string;
  [key: string]: unknown;
}

/** A saved group of accounts with destination defaults. */
export interface SocialSet {
  accounts?:
    | (SocialSetAccountInput & {
        platform: string;
        display_order: number;
        account_username?: string;
        account_avatar_url?: string;
      })[]
    | null;
  is_default?: boolean;
  created_at?: string;
  updated_at?: string;
  id: string;
  workspace_id: string;
  name?: string;
  [key: string]: unknown;
}

/** Filters for media.list. Dates are inclusive YYYY-MM-DD values. */
export interface ListMediaQuery {
  filter?: "all" | "used" | "unused" | "favorites";
  sort?: "newest" | "oldest" | "name" | "size" | "recently_used";
  search?: string;
  type?: string;
  source?: string;
  asset_kind?: string;
  lifecycle?: "library" | "temporary" | "trash" | "all";
  aspect?: "square" | "portrait" | "landscape";
  tag_id?: string;
  /** Comma-separated IDs. Items must have every tag. */
  tag_ids?: string;
  untagged?: boolean;
  min_width?: number;
  min_height?: number;
  max_width?: number;
  max_height?: number;
  date_from?: string;
  date_to?: string;
  /** 1 to 200. Default 50. */
  limit?: number;
  offset?: number;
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
  /** Account version this job sends, and its network. Set on delivery jobs. */
  rendition_id?: string;
  platform?: string;
  payload?: string;
  locked_at?: string;
  [key: string]: unknown;
}

/** Filters and paging for `jobs.list`. */
export interface ListJobsQuery {
  category?: "publishing";
  run_from?: string;
  run_before?: string;
  cursor?: string;
  workspace_id?: string;
  status?: string;
  /** 1 to 200. Default 50. */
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
  /** True while a Hosted workspace has no plan, so it can be read but not used. */
  plan_required?: boolean;
  sso_required?: boolean;
  sso_authenticated?: boolean;
  sso_identity_linked?: boolean;
  sso_provider_id?: string;
  sso_provider_name?: string;
}

/** Polling bounds for `jobs.wait` and `posts.wait`. */
export interface WaitOptions {
  /** Cancel polling, including an active status request or retry delay. */
  signal?: AbortSignal;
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
  follow_up_at?: string;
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
  triage_enabled?: boolean;
  items: EngagementItem[] | null;
  next_cursor?: string;
  sync_states: EngagementSyncState[] | null;
  total: number;
}
/** One Inbox item with its detail. */
export interface EngagementDetail {
  item: EngagementItem;
  parents: EngagementItem[] | null;
  /** Direct answers to the item, oldest first. */
  replies: EngagementItem[] | null;
  /** The latest reply that did not go out. Only people who may reply see it. */
  unresolved_reply?: UnresolvedReply;
}
/** A reply the network refused, never received, or never confirmed. */
export interface UnresolvedReply {
  job_id: string;
  body: string;
  /** An `unconfirmed` reply may already be public. Check there before sending it again. */
  state: "not_sent" | "unconfirmed";
  reason: "not_started" | "sign_in" | "rate_limited" | "rejected" | "unknown";
  attempted_at: string;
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

/** One weighted destination of a split link. `weight` is from 1 to 100. */
export interface TrackedLinkTarget {
  url: string;
  weight: number;
}
/** Fields for a new tracked link. Times are RFC 3339. */
export interface TrackedLinkInput {
  origin?: "standalone" | "post";
  /** Kept exactly as given, including UTM parameters. */
  destination: string;
  /** Active hostname. Defaults to the workspace default. */
  domain?: string;
  /** Custom path on the workspace's own domain. Generated when omitted. */
  slug?: string;
  title?: string;
  campaign?: string;
  tags?: string[];
  expires_at?: string;
  /** Destination used from `switch_at`. */
  next_destination?: string;
  switch_at?: string;
  /** Two or more weighted destinations. Omit for a single destination. */
  targets?: TrackedLinkTarget[];
}
/** Full replacement of a link's editable fields. An omitted field is cleared. */
export interface TrackedLinkUpdate {
  origin?: "standalone" | "post";
  destination: string;
  domain?: string;
  slug?: string;
  title?: string;
  campaign?: string;
  tags?: string[];
  expires_at?: string;
  next_destination?: string;
  switch_at?: string;
  targets?: TrackedLinkTarget[];
  /** Revision the edit was based on. */
  revision: number;
  status: "active" | "paused" | "archived";
}
/** A saved tracked link. */
export interface TrackedLink {
  origin: "standalone" | "post";
  id: string;
  domain: string;
  slug: string;
  destination: string;
  short_url: string;
  title: string;
  campaign: string;
  status: "active" | "paused" | "archived";
  created_at: string;
  tags: string[];
  revision: number;
  /** Stored clicks in the last 30 days. */
  clicks: number;
  /** A reviewed or published post uses this link, so its destinations are frozen. */
  locked: boolean;
  expires_at?: string;
  next_destination?: string;
  switch_at?: string;
  targets?: TrackedLinkTarget[];
}
/** A hostname that serves tracked links. */
export interface LinkDomain {
  id: string;
  hostname: string;
  status: "active" | "pending" | "disabled";
  /** TXT value for `_openpost.<hostname>`. Admins only. */
  challenge?: string;
  /** Run by the OpenPost installation for every workspace. */
  shared: boolean;
}
/** A page of tracked links with domains and the monthly allowance. */
export interface TrackedLinkLibrary {
  links: TrackedLink[];
  domains: LinkDomain[];
  /** Hostname for new links. Empty when none is ready. */
  default_domain: string;
  /** Active and pending branded domains per workspace. 0 means unlimited. */
  domain_limit: number;
  can_administer: boolean;
  /** Links matching the search. */
  total: number;
  /** Links created this UTC month. */
  used: number;
  /** Links allowed per UTC month. 0 means unlimited. */
  limit: number;
  /** CNAME target for a branded domain. Empty when there is none. */
  cname: string;
}
/** Clicks on one calendar day in the workspace time zone. */
export interface LinkDay {
  day: string;
  clicks: number;
}
/** Clicks for one value of a dimension, such as a country. */
export interface LinkBreakdown {
  dimension: string;
  label: string;
  clicks: number;
}
/** A published post that used a link. Do not credit a `shared` link's clicks to one post. */
export interface LinkPlacement {
  link_id: string;
  publication_id: string;
  account_id: string;
  platform: string;
  title: string;
  published_at: string;
  shared: boolean;
  clicks: number;
}
/** Results the network reported for a post. Missing values were not reported. */
export interface LinkNetworkResult {
  account_id: string;
  platform: string;
  impressions?: number;
  likes?: number;
  clicks?: number;
}
/** One saved version of a link's routing. */
export interface LinkVersion {
  revision: number;
  changed_at: string;
  destination: string;
  next_destination?: string;
  switch_at?: string;
  targets?: TrackedLinkTarget[];
  status: string;
  expires_at?: string;
}
/** Stored clicks for a workspace, link, or post. */
export interface TrackedLinkReport {
  has_attributable_links?: boolean;
  clicks: number;
  /** Some clicks in this period were not counted. */
  partial: boolean;
  days: number;
  updated_at: string;
  daily: LinkDay[];
  breakdowns: LinkBreakdown[];
  links: TrackedLink[];
  placements: LinkPlacement[];
  network: LinkNetworkResult[];
  /** Routing history, for a single-link report. */
  versions?: LinkVersion[];
}

/** Public matrix from capabilities.list. Resolve a draft for account-specific choices. */
export interface CapabilityMatrix {
  profiles: { key: string; name: string; description: string }[];
  capabilities: Capability[];
}

export interface Capability {
  provider: string;
  profile: string;
  output_profile: string;
  label: string;
  intents: string[] | null;
  media_shapes: string[] | null;
  validation_categories?: string[];
  text_limit?: number;
  title_required?: boolean;
  description_required?: boolean;
  native_scheduling: boolean;
  openpost_queued: boolean;
  requires_app_review: boolean;
  requires_public_media: boolean;
  media: MediaConstraint;
  content: Record<"alt_text" | "body" | "description" | "title", TextConstraint>;
  settings?: SettingDefinition[];
  notices?: SettingNotice[];
  caveats?: string[];
  metadata?: Record<string, string>;
  capability_revision: string;
  expires_at?: string;
  unavailable_reason?: string;
}

export interface TextConstraint {
  required: boolean;
  min_length?: number;
  max_length?: number;
  recommended_max_length?: number;
}

export interface MediaConstraint {
  min_count: number;
  max_count: number;
  allowed_mimes: string[] | null;
  requires_https_fetchable: boolean;
  requires_public_url: boolean;
  allowed_audio_codecs?: string[];
  allowed_video_codecs?: string[];
  aspect_ratios?: string[];
  audio_policy?: "optional" | "required" | "forbidden";
  max_duration_seconds?: number;
  max_frame_rate?: number;
  max_height?: number;
  max_image_size_bytes?: number;
  max_pixels?: number;
  max_short_side?: number;
  max_size_bytes?: number;
  max_video_aspect_ratio?: string;
  max_width?: number;
  min_height?: number;
  min_video_aspect_ratio?: string;
  min_width?: number;
  video_exclusive?: boolean;
}

export interface SettingCondition {
  key: string;
  operator: "equals" | "not_equals" | "present" | "absent" | "in";
  value?: unknown;
}

export interface SettingNotice {
  key: string;
  text: string;
  placement: "setting" | "publish" | "published";
  after?: string;
  dependencies?: SettingCondition[];
  links?: { label: string; url: string }[];
}

export interface SettingDefinition {
  key: string;
  label: string;
  message_key: string;
  group: "content" | "conversation" | "distribution" | "disclosure" | "media_accessibility";
  scope: "destination" | "segment" | "media_item";
  type: string;
  control: string;
  required: boolean;
  required_policy?: "never" | "always" | "when_available";
  post_only?: boolean;
  intents?: string[];
  output_profiles?: string[];
  media_shapes?: string[];
  default?: unknown;
  constraints?: {
    accept?: string[];
    date_time?: boolean;
    local_date_time?: boolean;
    min_items?: number;
    max_items?: number;
    min_length?: number;
    max_length?: number;
    minimum?: number;
    maximum?: number;
    pattern?: string;
    unique_items?: boolean;
  };
  dependencies?: SettingCondition[];
  conflicts?: SettingCondition[];
  options?: string[];
  /** Pass this account-resolved source to accounts.publishingOptions when available. */
  options_source?: string;
  capability?: string;
  access_requirements?: string[];
  unavailable_reason?: string;
  help?: string;
  legacy?: boolean;
  parent?: string;
  disabled_when?: SettingCondition[];
  disabled_reason?: string;
  option_rules?: {
    value: string;
    disabled_when: SettingCondition[];
    reason: string;
  }[];
  requires_any_of?: string[];
  requires_any_of_message?: string;
}

export interface ResolveCapabilitySegmentInput {
  id: string;
  content?: string;
  title?: string;
  description?: string;
  url?: string;
  media?: { media_id: string; alt_text?: string }[];
  settings?: Record<string, unknown>;
}

export interface ResolveCapabilitiesInput {
  account_ids: string[];
  segments: ResolveCapabilitySegmentInput[];
  account_segments?: Record<string, ResolveCapabilitySegmentInput[]>;
  account_settings?: Record<string, Record<string, unknown>>;
  requested_output_profiles?: Record<string, string>;
  creation_preset?: "post" | "thread" | "story" | "short_video" | "video";
  /** @deprecated Use creation_preset. */
  intent?: ResolveCapabilitiesInput["creation_preset"];
  source_url?: string;
  locale?: string;
  region?: string;
}

export interface ReadinessDecision {
  state: string;
  advertisable: boolean;
  analytics_ready: boolean;
  connectable: boolean;
  discoverable: boolean;
  executable: boolean;
  observable: boolean;
  publishable: boolean;
  blockers?: { code: string; detail?: string }[];
  contract_digest?: string;
  facts: Record<
    | "approval"
    | "authorization"
    | "configuration"
    | "control"
    | "live_certification"
    | "local_test"
    | "policy",
    string
  >;
}

export interface ResolvedAccountCapability extends Capability {
  account_id: string;
  compatible: boolean;
  format_selection_required: boolean;
  posting_as?: string;
  segment_strategy: "preserve" | "join";
  available_formats:
    | {
        output_profile: string;
        profile: string;
        label: string;
        compatible: boolean;
      }[]
    | null;
  active_constraints: Record<string, unknown>;
  setting_groups: { key: string; settings: SettingDefinition[] }[] | null;
  dynamic_options?: Record<string, PublishingOption[]>;
  issues: ValidationIssue[] | null;
  immediate_readiness: ReadinessDecision;
  scheduled_readiness: ReadinessDecision;
}

export interface ResolvedCapabilities {
  accounts: ResolvedAccountCapability[];
}

export interface PublishingOptionsQuery {
  search?: string;
  locale?: string;
  region?: string;
  cursor?: string;
  context?: string;
  /** 1 to 100. Default 25. */
  limit?: number;
}

export interface PublishingOption {
  label: string;
  value: string;
}

export interface PublishingOptionsPage {
  options: PublishingOption[];
  next_cursor?: string;
}

export interface SocialSetAccountInput {
  social_account_id: string;
  default_output_profile?: string;
  default_settings?: Record<string, unknown>;
  default_segment_settings?: Record<string, unknown>;
}

export interface CreateSocialSetInput {
  workspace_id: string;
  name: string;
  accounts: SocialSetAccountInput[];
  is_default?: boolean;
  locale?: string;
  region?: string;
}
