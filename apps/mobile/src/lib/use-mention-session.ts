import {
  rememberMentionClipboardTargets,
  knownMentionClipboardTarget,
} from "@/lib/mention-clipboard";
import { useEffect, useRef, useState } from "react";
import {
  accountMentionMinimumQueryLength,
  supportsAccountMentionLookup,
  type PostTextValue,
  type MentionCandidate,
} from "@openpost/platform-text/mentions";
import { useQuery } from "@tanstack/react-query";
import {
  mentionLookupQueryOptions,
  savedMentionsQueryOptions,
  OpenPostQueryError,
} from "@openpost/query-catalog";
import { nativeMentionLookupAPI, nativeSavedMentionAPI } from "@/lib/mention-lookup";

type MentionScope = {
  accountId?: string;
  platform?: string;
  accountKind?: string;
  workspaceId: string;
};

function targetKey(target: MentionCandidate["target"], text: string) {
  return JSON.stringify([target, text]);
}

export function useMentionSession(
  { workspaceId, accountId, platform, accountKind }: MentionScope,
  value: PostTextValue,
) {
  const allowed = useRef(
    new Set((value.mentions ?? []).map((span) => targetKey(span.target, span.text))),
  );
  const [query, setQuery] = useState<string | null>(null);
  const [debounced, setDebounced] = useState("");
  const libraryMode = !accountId && !!workspaceId;
  const supported =
    libraryMode || (!!accountId && supportsAccountMentionLookup(platform ?? "", accountKind));
  const minimumQueryLength = accountMentionMinimumQueryLength(platform ?? "", accountKind);
  useEffect(() => {
    value.mentions?.forEach((span) => allowed.current.add(targetKey(span.target, span.text)));
    rememberMentionClipboardTargets(workspaceId, value.mentions ?? []);
  }, [value, workspaceId]);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query ?? ""), 180);
    return () => clearTimeout(timer);
  }, [query]);
  const canSearchAccount = query !== null && query.trim().length >= minimumQueryLength;
  const showingSuggestions = supported && query !== null && (libraryMode || canSearchAccount);
  const searchOptions = mentionLookupQueryOptions(
    nativeMentionLookupAPI,
    workspaceId,
    accountId ?? "",
    debounced,
    minimumQueryLength,
  );
  const search = useQuery({
    ...searchOptions,
    enabled:
      searchOptions.enabled && !libraryMode && supported && canSearchAccount && query === debounced,
  });
  const library = useQuery({
    ...savedMentionsQueryOptions(nativeSavedMentionAPI, workspaceId),
    enabled: libraryMode && query !== null,
  });
  const active = query === debounced;
  const candidates: MentionCandidate[] = libraryMode
    ? (library.data ?? [])
        .filter((entry) =>
          [entry.name, ...entry.profiles.map((profile) => profile.text)].some((text) =>
            text.toLocaleLowerCase().includes((query ?? "").toLocaleLowerCase()),
          ),
        )
        .map((entry) => ({
          label: entry.name,
          detail: entry.profiles.map((profile) => profile.text).join(" · "),
          target: {
            provider: "workspace",
            kind: "profile",
            id: entry.id,
            profiles: entry.profiles,
          },
        }))
    : active
      ? (search.data?.candidates ?? [])
      : [];
  const loading = libraryMode
    ? library.isFetching
    : canSearchAccount && (!active || search.isFetching);
  const lookupError =
    active && search.error
      ? search.error instanceof OpenPostQueryError && search.error.status === 403
        ? "The provider has not granted mention search access. Check the account and app permissions."
        : search.error instanceof OpenPostQueryError && search.error.status === 429
          ? "Mention search is rate limited. Try again later."
          : "Could not search mentions. Try again."
      : null;

  function acceptsMention(span: NonNullable<PostTextValue["mentions"]>[number]) {
    return (
      allowed.current.has(targetKey(span.target, span.text)) ||
      knownMentionClipboardTarget(workspaceId, span)
    );
  }

  function rememberCandidate(candidate: MentionCandidate) {
    allowed.current.add(targetKey(candidate.target, candidate.label));
    rememberMentionClipboardTargets(workspaceId, [
      {
        start: 0,
        end: new TextEncoder().encode(candidate.label).length,
        text: candidate.label,
        target: candidate.target,
      },
    ]);
  }

  function retryLookup() {
    if (libraryMode) void library.refetch();
    else void search.refetch();
  }

  return {
    query,
    setQuery,
    supported,
    showingSuggestions,
    candidates,
    loading,
    error: libraryMode && library.error ? "Could not load saved mentions. Try again." : lookupError,
    acceptsMention,
    rememberCandidate,
    retryLookup,
  };
}
