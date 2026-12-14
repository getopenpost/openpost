import { getContext, setContext } from "svelte";
import type { PreviewFormat } from "./model";

/**
 * English defaults for every string the previews render themselves. The package
 * has no catalogue, so a host passes translations as `labels`; each label it
 * leaves out stays English. A `{name}` token is replaced where the label is used.
 */
export const defaultPreviewLabels = {
  // Video player.
  play: "Play video",
  pause: "Pause video",
  error: "Could not play video.",

  // Placeholders and timestamps.
  now: "Now",
  yourName: "Your name",
  yourPost: "Your post will appear here.",
  yourCaption: "Your caption will appear here.",
  yourVideoTitle: "Your video title",
  yourVideoDescription: "Your video description will appear here.",
  yourDocumentTitle: "Your document title",
  untitledPost: "Untitled post",
  unavailableTitle: "Preview unavailable",
  unavailableBody: "We cannot show a preview for this account yet.",

  // Region names. `{platform}` and `{format}` are filled in.
  previewOf: "{platform} {format} preview",
  pagePreview: "{platform} page preview",
  playerOf: "{platform} {format} player",
  telegramMessage: "Telegram channel message",
  formatPost: "post",
  formatThread: "thread",
  formatStory: "story",
  formatReel: "reel",
  formatShort: "short",
  formatVideo: "video",
  formatPhoto: "photo",
  formatDocument: "document",

  // Media and documents.
  public: "Public",
  verified: "Verified",
  previousMedia: "Previous media",
  nextMedia: "Next media",
  mediaPosition: "Media position",
  showMedia: "Show media {number}",
  previousPage: "Previous page",
  nextPage: "Next page",
  document: "Document",
  documentPreview: "Document preview",
  documentPage: "Document page {number}",
  fileAttachment: "File attachment",
  loadingDocument: "Loading document…",
  tryAgain: "Try again",
  documentPasswordError: "This document needs a password. Upload an unlocked PDF to preview it.",
  documentLoadError:
    "The document could not load. Check the file and its access permissions, then try again.",
  pageRenderError: "This page could not render. Try another page or upload a new PDF.",
  videoPreview: "Video preview",
  storyPreview: "Story preview",
  photoPreview: "Photo preview",
  pinImagePreview: "Pin image preview",
  addMediaHint: "Add a photo or video to preview this post.",

  // Text, warnings, polls and cards.
  seeMore: "See more",
  seeLess: "See less",
  moreLower: "more",
  contentWarning: "Content warning",
  showMore: "Show more",
  hide: "Hide",
  pollPreview: "Poll preview",
  chooseOne: "Choose one",
  chooseMany: "Choose one or more",
  option: "Option {number}",
  quotedPost: "Quoted post",
  author: "Author",
  you: "You",

  // Actions.
  postActions: "Post actions",
  messageActions: "Message actions",
  pinActions: "Pin actions",
  upvote: "Upvote",
  downvote: "Downvote",
  reply: "Reply",
  repost: "Repost",
  like: "Like",
  dislike: "Dislike",
  bookmark: "Bookmark",
  save: "Save",
  share: "Share",
  comment: "Comment",
  download: "Download",
  more: "More",
  views: "Views",
  boost: "Boost",
  favorite: "Favorite",
  star: "Star",
  quote: "Quote",
  send: "Send",
  support: "Support",
  addReaction: "Add reaction",
  edit: "Edit",
  react: "React",
  follow: "Follow",
  subscribe: "Subscribe",
  addComment: "Add a comment",
  comments: "Comments",
  votes: "Votes",

  // Engagement lines and channel chrome.
  engagementFacebook: "0 comments · 0 shares",
  engagementLinkedIn: "0 comments · 0 reposts",
  zeroViews: "0 views",
  noComments: "No comments.",
  sortBy: "Sort by",
  by: "by",
  byHandle: "By {handle}",
  originalSound: "Original sound",
  originalAudio: "Original audio · {handle}",
  sendMessage: "Send message…",
  commit: "Commit {hash}",

  // Google Business Profile.
  book: "Book",
  orderOnline: "Order online",
  shop: "Shop",
  learnMore: "Learn more",
  signUp: "Sign up",
  callNow: "Call now",
  code: "Code:",
  viewOffer: "View offer",

  // Page chrome.
  home: "Home",
  search: "Search",
  searchPlatform: "Search {platform}",
  explore: "Explore",
  notifications: "Notifications",
  messages: "Messages",
  profile: "Profile",
  settings: "Settings",
  create: "Create",
  saved: "Saved",
  groups: "Groups",
  friends: "Friends",
  feeds: "Feeds",
  history: "History",
  playlists: "Playlists",
  following: "Following",
  videoNav: "Video",
} as const satisfies Record<string, string>;

export type PreviewLabelKey = keyof typeof defaultPreviewLabels;
export type PreviewLabels = { [Key in PreviewLabelKey]?: string };
export type ResolvedPreviewLabels = Record<PreviewLabelKey, string>;

const labelsKeys = Object.keys(defaultPreviewLabels) as PreviewLabelKey[];
const labelsContext = Symbol("social-preview-labels");

type LabelsResolver = () => PreviewLabels | undefined;

/** Each label a nested preview does not set comes from the nearest preview above it. */
export function providePreviewLabels(resolve: LabelsResolver) {
  const inherited = getContext<LabelsResolver | undefined>(labelsContext);
  setContext<LabelsResolver>(labelsContext, () => {
    const outer = inherited?.();
    const own = resolve();
    const merged: PreviewLabels = {};
    for (const key of labelsKeys) merged[key] = own?.[key] || outer?.[key];
    return merged;
  });
}

/** The labels in force for this component, with English for any the host left out. */
export function previewLabels(): () => ResolvedPreviewLabels {
  const resolve = getContext<LabelsResolver | undefined>(labelsContext);
  return () => {
    const labels = resolve?.();
    const resolved = { ...defaultPreviewLabels } as ResolvedPreviewLabels;
    for (const key of labelsKeys) resolved[key] = labels?.[key] || defaultPreviewLabels[key];
    return resolved;
  };
}

/** Replaces each `{name}` token in a label. */
export function fillLabel(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/gu, (token, name: string) =>
    name in values ? String(values[name]) : token,
  );
}

const formatKeys = {
  post: "formatPost",
  thread: "formatThread",
  story: "formatStory",
  reel: "formatReel",
  short: "formatShort",
  video: "formatVideo",
  photo: "formatPhoto",
  document: "formatDocument",
} as const satisfies Record<PreviewFormat, PreviewLabelKey>;

export function formatLabel(labels: ResolvedPreviewLabels, format: PreviewFormat): string {
  return labels[formatKeys[format]];
}
