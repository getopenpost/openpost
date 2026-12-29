"use client";

import { docsPath } from "@openpost/social-images";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import { Search } from "lucide-react";
import { SearchShortcut } from "./search-shortcut";

/** The documentation hub's opening: what OpenPost does, search, and the brand illustration. */
export function HomeHero({ title, description }: { title: string; description?: string }) {
  const { setOpenSearch } = useSearchContext();
  return (
    <header className="docs-home-hero">
      <div className="docs-home-hero-text">
        <p className="docs-home-eyebrow">OpenPost documentation</p>
        <h1>{title}</h1>
        {description && <p className="docs-home-lead">{description}</p>}
        <button type="button" className="docs-home-search" onClick={() => setOpenSearch(true)}>
          <Search size={18} aria-hidden="true" />
          <span>Search for a task or feature</span>
          <SearchShortcut />
        </button>
      </div>
      <figure className="docs-home-art" aria-hidden="true">
        <img
          src={docsPath("/assets/marketing/paper-plane.webp")}
          alt=""
          width={1200}
          height={800}
          fetchPriority="high"
        />
      </figure>
    </header>
  );
}
