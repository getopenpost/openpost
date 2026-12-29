"use client";
import { ditherSurface } from "@openpost/dither";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import { useEffect, useRef } from "react";
import { documentationSection, documentationSections, isDocumentationHome } from "@/lib/sections";
import {
  BookOpen,
  Server,
  Search,
  ArrowUpRight,
  Github,
  Bot,
  Clapperboard,
  Image as ImageIcon,
  Workflow,
  Braces,
  FileCode,
} from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { SearchShortcut } from "./search-shortcut";

export function SectionNav() {
  const pathname = usePathname();
  const { setOpenSearch } = useSearchContext();
  const section = isDocumentationHome(pathname) ? undefined : documentationSection(pathname);
  const openApp = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (!openApp.current) return;
    const surface = ditherSurface(openApp.current, {
      kind: "button",
      interactive: true,
    });
    return () => surface.destroy();
  }, []);
  const navigation = useRef<HTMLElement>(null);
  const sectionIcons = {
    guides: BookOpen,
    "video-editor": Clapperboard,
    "image-editor": ImageIcon,
    workflows: Workflow,
    automate: Braces,
    mcp: Bot,
    "self-hosting": Server,
    "api-reference": FileCode,
  };
  useEffect(() => {
    const nav = navigation.current;
    const active = nav?.querySelector<HTMLElement>("[aria-current]");
    if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
    nav.scrollTo({
      left: active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2,
    });
  }, [section?.id]);
  // Fade the edge that hides more sections, so a cut-off label reads as scrollable.
  useEffect(() => {
    const nav = navigation.current;
    if (!nav) return;
    const update = () => {
      const end = nav.scrollWidth - nav.clientWidth;
      const offset = Math.abs(nav.scrollLeft);
      nav.dataset.overflowStart = String(offset > 4);
      nav.dataset.overflowEnd = String(end - offset > 4);
    };
    update();
    nav.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(nav);
    return () => {
      nav.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, []);
  return (
    <header className="docs-header">
      <a className="docs-skip-link" href="#nd-page">
        Skip to content
      </a>
      <div className="docs-topbar">
        <Link href="/" className="docs-brand">
          <BrandMark />
          OpenPost<span className="docs-brand-label">Docs</span>
        </Link>
        <button type="button" className="docs-search" onClick={() => setOpenSearch(true)}>
          <Search size={17} />
          <span>Search documentation...</span>
          <SearchShortcut />
        </button>
        <div className="docs-header-actions">
          <a href="https://github.com/getopenpost/openpost" className="docs-github">
            <Github size={16} />
            GitHub
          </a>
          <a
            ref={openApp}
            data-dither-button="always"
            href="https://app.openpo.st"
            className="docs-open-app"
          >
            Open OpenPost
            <ArrowUpRight size={16} />
          </a>
        </div>
      </div>
      <nav ref={navigation} className="docs-sections" aria-label="Documentation sections">
        {documentationSections.map(({ id, href, label }) => {
          const Icon = sectionIcons[id];
          return (
            <Link key={id} href={href} aria-current={section?.id === id ? "page" : undefined}>
              <Icon size={17} aria-hidden="true" />
              {label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
