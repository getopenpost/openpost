"use client";
import { useDocsSearch } from "fumadocs-core/search/client";
import { staticClient } from "fumadocs-core/search/client/orama-static";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { documentationSections } from "@/lib/sections";
import { rankSearchResults, searchTerm, type SearchResult } from "@/lib/search-ranking";
import { docsPath } from "@openpost/social-images";
import { captureTelemetryEvent } from "@openpost/telemetry";
import {
  SearchDialog,
  SearchDialogContent,
  SearchDialogHeader,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
  SearchDialogClose,
  TagsList,
  TagsListItem,
  type SharedProps,
} from "fumadocs-ui/components/dialog/search";

// Shown before the reader types and when nothing matches.
const popularPages = [
  { url: "/guides/quickstart", title: "Schedule your first post" },
  { url: "/guides/scheduling", title: "Schedule posts" },
  { url: "/guides/accounts", title: "Connect accounts" },
  { url: "/video-editor", title: "Edit a video" },
  { url: "/image-editor", title: "Design an image" },
  { url: "/guides/troubleshooting", title: "Fix a failed post" },
];
const popularResults: SearchResult[] = popularPages.map(({ url, title }) => ({
  id: `popular:${url}`,
  url,
  type: "page",
  content: title,
}));

export default function Search(props: SharedProps) {
  const [tag, setTag] = useState<string>();
  const returnFocus = useRef<HTMLElement | null>(null);
  const client = useMemo(() => {
    // Search deep, so a guide that mentions the subject once can still be
    // ranked, and leave the words that carry no meaning out of the lookup.
    const documentation = staticClient({
      tag,
      from: docsPath("/api/search"),
      search: { limit: 300, groupBy: { properties: ["page_id"], maxResult: 4 } },
    });
    return {
      ...documentation,
      search: (term: string) => documentation.search(searchTerm(term)),
    };
  }, [tag]);
  const { search, setSearch, query } = useDocsSearch({
    client,
  });
  const lastMeasured = useRef<string | null>(null);
  useEffect(() => {
    if (!search.trim() || query.isLoading || query.error || !Array.isArray(query.data)) return;
    const key = `${tag ?? ""}\u0000${search}`;
    if (lastMeasured.current === key) return;
    lastMeasured.current = key;
    captureTelemetryEvent("docs search used", {
      result_count: query.data.length,
    });
  }, [search, tag, query.isLoading, query.error, query.data]);
  const results = useMemo(
    () =>
      !query.isLoading && !query.error && Array.isArray(query.data)
        ? rankSearchResults(query.data as SearchResult[], search, tag)
        : null,
    [query.data, query.isLoading, query.error, search, tag],
  );
  const showPopular = !search.trim();
  return (
    <SearchDialog
      {...props}
      search={search}
      onSearchChange={setSearch}
      onSelect={() => {
        returnFocus.current = null;
      }}
      isLoading={query.isLoading}
      error={query.isLoading || showPopular ? undefined : query.error}
    >
      <SearchDialogOverlay className="docs-search-overlay" />
      <SearchDialogContent
        className="docs-search-dialog"
        onOpenAutoFocus={() => {
          // A quick reopen can precede Radix restoring focus to the original trigger.
          const active = document.activeElement;
          if (active instanceof HTMLElement && active !== document.body)
            returnFocus.current = active;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement === document.body) {
            returnFocus.current?.focus({ preventScroll: true });
            returnFocus.current = null;
          }
        }}
        onKeyDown={(event) => {
          // Fumadocs selects the active result on window keydown. Let buttons
          // and links receive their native Enter action instead.
          if (event.key === "Enter" && (event.target as Element).closest("a, button"))
            event.stopPropagation();
        }}
      >
        <SearchDialogHeader>
          <SearchDialogInput placeholder="Search OpenPost docs..." />
          <SearchDialogClose />
        </SearchDialogHeader>
        <TagsList
          className="docs-search-filters"
          role="group"
          aria-label="Search sections"
          tag={tag}
          onTagChange={setTag}
        >
          <button type="button" aria-pressed={!tag} onClick={() => setTag(undefined)}>
            All docs
          </button>
          {documentationSections.map(({ id, label }) => (
            <TagsListItem key={id} value={id} tabIndex={0} aria-pressed={tag === id}>
              {label}
            </TagsListItem>
          ))}
        </TagsList>
        {showPopular && <p className="docs-search-hint">Popular pages</p>}
        <SearchDialogList
          items={showPopular ? popularResults : results}
          Empty={() => (
            <div role="status" className="docs-search-empty">
              <p>No results for “{search.trim()}”.</p>
              <p>Try fewer words or open a popular guide.</p>
              <ul>
                {popularPages.slice(0, 4).map(({ url, title }) => (
                  <li key={url}>
                    <Link href={url} onClick={() => props.onOpenChange(false)}>
                      {title}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        />
      </SearchDialogContent>
    </SearchDialog>
  );
}
